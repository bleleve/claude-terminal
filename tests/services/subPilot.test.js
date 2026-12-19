/**
 * A sub-pilot: a session of a topic that is not its pilot, and opens
 * sessions of its own in it (terminal/topics.js leads). Seen with a design
 * session inside a topic another session piloted: the four sessions it
 * briefed were framed as from "a session", reported to the topic's pilot,
 * were never watched for a stall on their own lead, and the crew's
 * proposals about them showed on the pilot's tab. A sub-pilot hears only
 * when their work lands or waits on it (done, ready): their questions and
 * the work they find still go to the topic's pilot.
 *
 * The tabs, the autopilot state, the relayed format, the topic rules and the
 * session file are real; TerminalManager, the toast, the board and the
 * bridge are faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({
  pilotOf: jest.fn(),
  sendToTab: jest.fn(() => ({ ok: true })),
  revealTab: jest.fn(),
  closeTerminal: jest.fn(),
  listTopics: jest.fn(() => []),
}));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/renderer/ui/components/MoveBoard', () => ({ overviewOf: () => null, refreshOverviews: jest.fn().mockResolvedValue(0) }));
jest.mock('../../src/renderer/services/TerminalSessionService', () => ({ saveTerminalSessions: jest.fn() }));

const A = require('../../src/shared/autopilot');
const topics = require('../../src/renderer/ui/components/terminal/topics');
const { createTabForMcp } = require('../../src/renderer/features/mcpTabCreate');
const { framedFor, sendForMcp } = require('../../src/renderer/features/mcpTabSend');
const Reports = require('../../src/renderer/services/PilotReports');
const Crew = require('../../src/renderer/services/AutopilotCrew');
const { parseRelayed } = require('../../src/renderer/ui/components/chat/relayedReports');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const { terminalsState, getTerminal, updateTerminal } = require('../../src/renderer/state/terminals.state');
const TM = require('../../src/renderer/ui/components/TerminalManager');

const MIN = 60 * 1000;
const NOW = Date.UTC(2026, 11, 13, 21, 0);
const project = { id: 'p1', name: 'demo-app', path: '/code/demo-app' };
const topic = { id: 'tp1', name: 'Checkout revamp', color: 'blue' };
const review = { id: 'tp2', name: 'Review', color: 'red' };

function tab(id, extra = {}) {
  return [id, { project, mode: 'chat', status: 'ready', name: `Tab ${id}`, tabId: `t-${id}`, claudeSessionId: `s${id}`, topic, restedAt: NOW - 60 * MIN, ...extra }];
}

/** The topic's pilot; a design session in it, which pilots nothing; a session it briefed; one the pilot runs. */
const pilot = (extra = {}) => tab(1, { name: 'Checkout plan', topicRole: 'pilot', ...extra });
const design = (extra = {}) => tab(2, { name: 'Design pass', ...extra });
const DESIGN_LEAD = { tabId: 't-2', sessionId: 's2', name: 'Design pass' };
const mockup = (extra = {}) => tab(3, { name: 'Mockups 1/2', ledBy: DESIGN_LEAD, ...extra });
const ticket = (extra = {}) => tab(4, { name: 'ENG-101 Retry policy', ...extra });

let api;

function seed(tabs = [pilot(), design(), mockup(), ticket()]) {
  terminalsState.set({ terminals: new Map(tabs), activeTerminal: null });
}

beforeEach(() => {
  jest.clearAllMocks();
  TM.pilotOf.mockImplementation((topicId) => [...terminalsState.get().terminals].find(([, td]) => td.topic?.id === topicId && td.topicRole === 'pilot')?.[0] ?? null);
  TM.sendToTab.mockImplementation(() => ({ ok: true }));
  Crew._reset();
  Reports._reset();
  api = {
    autopilot: { crewRecord: jest.fn(), crewHandled: jest.fn() },
    chat: { loadHistory: jest.fn(async () => ({ success: true, messages: [{ role: 'assistant', type: 'text', text: 'The mockups are in mockups.html.' }] })) },
  };
  window.electron_api = api;
  seed();
});

describe('who leads whom (terminal/topics.js)', () => {
  const terminals = () => terminalsState.get().terminals;

  test('a session leads what it opened in its topic; the pilot leads the rest, and nobody leads the pilot', () => {
    expect(topics.leadOf(terminals(), 3)).toBe(2);
    expect(topics.leadOf(terminals(), 4)).toBeNull();
    expect(topics.leadOf(terminals(), 2)).toBeNull();
    expect(topics.leadOf(terminals(), 1)).toBeNull();
    expect(topics.ledChildren(terminals(), 2)).toEqual([3]);
    expect(topics.ledChildren(terminals(), 1)).toEqual([]);
  });

  test('after a restart, when every tab has a new tab id, its conversation names the lead', () => {
    seed([pilot(), design({ tabId: 't-2-restored' }), mockup()]);
    expect(topics.leadOf(terminals(), 3)).toBe(2);
  });

  test('a lead that closed, left the topic or runs in the terminal leads nothing: the topic pilot takes over', () => {
    seed([pilot(), mockup()]);
    expect(topics.leadOf(terminals(), 3)).toBeNull();
    seed([pilot(), design({ topic: review }), mockup()]);
    expect(topics.leadOf(terminals(), 3)).toBeNull();
    seed([pilot(), design({ mode: 'terminal' }), mockup()]);
    expect(topics.leadOf(terminals(), 3)).toBeNull();
  });

  test('in a topic nobody made a pilot of, nobody leads anybody, whatever a tab recorded', () => {
    seed([design(), mockup(), ticket()]);
    expect(topics.hasPilot(terminals(), topic.id)).toBe(false);
    expect(topics.leadOf(terminals(), 3)).toBeNull();
    expect(topics.ledChildren(terminals(), 2)).toEqual([]);
    // A pilot made later: the record counts from then on.
    seed([pilot(), design(), mockup(), ticket()]);
    expect(topics.hasPilot(terminals(), topic.id)).toBe(true);
    expect(topics.leadOf(terminals(), 3)).toBe(2);
  });

  test('what a tab keeps of its lead: an id at least, its name cut short', () => {
    expect(topics.normalizeLedBy(null)).toBeNull();
    expect(topics.normalizeLedBy({ name: 'x' })).toBeNull();
    expect(topics.normalizeLedBy({ sessionId: 's2', tabId: 7 })).toEqual({ tabId: null, sessionId: 's2', name: '' });
    expect(topics.ledByOf(design()[1])).toEqual(DESIGN_LEAD);
  });
});

describe('who hears the end of its work (topics.js reportsToLead, ledByAfterMessage)', () => {
  const terminals = () => terminalsState.get().terminals;
  const td = (id) => terminals().get(id);

  test('its lead, unless the topic pilot gave it work since; nobody for a session nobody leads', () => {
    expect(topics.reportsToLead(terminals(), 3)).toBe(2);
    expect(topics.reportsToLead(terminals(), 4)).toBeNull();
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    expect(topics.reportsToLead(terminals(), 3)).toBeNull();
    // Still led: what its lead sends it is a pilot's.
    expect(topics.leadOf(terminals(), 3)).toBe(2);
    expect(topics.normalizeLedBy({ ...DESIGN_LEAD, yielded: 'yes' })).toEqual(DESIGN_LEAD);
  });

  test('the topic pilot giving it work takes the end of it; its lead writing again takes it back', () => {
    expect(topics.ledByAfterMessage(td(1), td(3))).toEqual({ ...DESIGN_LEAD, yielded: true });
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    expect(topics.ledByAfterMessage(td(2), td(3))).toEqual(DESIGN_LEAD);
    expect(topics.ledByAfterMessage(td(1), td(3))).toBeUndefined();
  });

  test('the topic pilot answering the question it sent up gives it no work of its own', () => {
    seed([pilot(), design(), mockup({ onHold: { kind: 'question', reason: 'Which first?', by: 't-1' } })]);
    expect(topics.ledByAfterMessage(td(1), td(3))).toBeUndefined();
    seed([pilot(), design(), mockup({ onHold: { kind: 'hold', reason: 'Wait', by: 't-1' } })]);
    expect(topics.ledByAfterMessage(td(1), td(3))).toEqual({ ...DESIGN_LEAD, yielded: true });
  });

  test('anyone else writing changes nothing', () => {
    expect(topics.ledByAfterMessage(td(4), td(3))).toBeUndefined();
    expect(topics.ledByAfterMessage({ ...td(1), topic: review }, td(3))).toBeUndefined();
    expect(topics.ledByAfterMessage(td(1), td(4))).toBeUndefined();
    expect(topics.ledByAfterMessage(null, td(3))).toBeUndefined();
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } }), ticket()]);
    expect(topics.ledByAfterMessage(td(4), td(3))).toBeUndefined();
  });

  test('a tab_send from the topic pilot yields it, one from its lead takes it back (features/mcpTabSend.js)', () => {
    const TerminalManager = {
      pilotOf: (...a) => TM.pilotOf(...a),
      sendToTab: TM.sendToTab,
      getTabByTabId: (tabId) => {
        const hit = [...terminals()].find(([, t]) => t.tabId === tabId);
        return hit ? { id: hit[0], data: hit[1] } : null;
      },
    };
    const crew = { refuseSend: () => null };
    sendForMcp({ tabId: 't-3', content: 'Also check the flaky case', callerTabId: 't-1' }, { TerminalManager, crew });
    expect(getTerminal(3).ledBy).toEqual({ ...DESIGN_LEAD, yielded: true });
    sendForMcp({ tabId: 't-3', content: 'Then finish the mockups', callerTabId: 't-2' }, { TerminalManager, crew });
    expect(getTerminal(3).ledBy).toEqual(DESIGN_LEAD);
    // A send that did not go through changes nothing.
    TM.sendToTab.mockImplementationOnce(() => ({ ok: false }));
    sendForMcp({ tabId: 't-3', content: 'x', callerTabId: 't-1' }, { TerminalManager, crew });
    expect(getTerminal(3).ledBy).toEqual(DESIGN_LEAD);
  });
});

describe('the session a sub-pilot opens (features/mcpTabCreate.js)', () => {
  function deps() {
    const terminals = terminalsState.get().terminals;
    let next = 100;
    const TerminalManager = {
      pilotOf: TM.pilotOf,
      createTerminal: jest.fn(async (_project, options) => {
        const id = next++;
        const td = { tabId: `t-${id}`, project: _project, mode: options.mode, name: options.name || _project.name };
        if (options.topic) td.topic = topics.normalizeTopic(options.topic);
        if (options.topic && options.ledBy) td.ledBy = topics.normalizeLedBy(options.ledBy);
        terminals.set(id, td);
        return id;
      }),
    };
    const update = jest.fn((id, patch) => Object.assign(terminals.get(id), patch));
    return { TerminalManager, update, deps: { getProject: () => project, TerminalManager, getTerminals: () => terminals, skipPermissionsSetting: () => false, updateTerminal: update } };
  }
  const briefOf = (d) => parseRelayed(d.TerminalManager.createTerminal.mock.calls.at(-1)[1].initialPrompt)[0];

  test("gets its brief as its pilot's, and is led by it", async () => {
    const d = deps();
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', name: 'Mockups 2/2', prompt: 'Draw the empty states', callerTabId: 't-2' }, d.deps);
    expect(res).toMatchObject({ ok: true, topic: 'Checkout revamp' });
    // A pilot's brief, labelled in its chat as from the session that opened it.
    expect(briefOf(d)).toMatchObject({ sender: 'pilot', lead: true, from: 'Design pass', body: 'Draw the empty states' });
    // Recorded as it joins the topic, so its tab is drawn with its lead named.
    expect(d.TerminalManager.createTerminal.mock.calls.at(-1)[1].ledBy).toEqual(DESIGN_LEAD);
    expect(topics.leadOf(terminalsState.get().terminals, 100)).toBe(2);
  });

  test("the topic's pilot leads what it opens as before, with nothing recorded", async () => {
    const d = deps();
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: 'Pick up ENG-102', callerTabId: 't-1' }, d.deps);
    expect(briefOf(d)).toMatchObject({ sender: 'pilot', from: 'Checkout plan' });
    expect(briefOf(d)).not.toHaveProperty('lead');
    expect(d.update).not.toHaveBeenCalled();
    expect(d.TerminalManager.createTerminal.mock.calls.at(-1)[1]).not.toHaveProperty('ledBy');
  });

  test('in a topic without a pilot, a session it opens is a session like any other: no pilot brief, nothing recorded', async () => {
    seed([design(), ticket()]);
    const d = deps();
    const res = await createTabForMcp({ projectId: 'p1', mode: 'chat', name: 'Mockups 2/2', prompt: 'Draw the empty states', callerTabId: 't-2' }, d.deps);
    expect(res).toMatchObject({ ok: true, topic: 'Checkout revamp' });
    expect(briefOf(d)).toMatchObject({ sender: 'session', from: 'Design pass' });
    expect(d.update).not.toHaveBeenCalled();
  });

  test('nothing is led outside its topic, nor by a session in none, nor in a terminal', async () => {
    seed([pilot(), design(), [5, { project, mode: 'chat', name: 'Loose', tabId: 't-5' }], [6, { project, mode: 'chat', name: 'Reviewer', tabId: 't-6', topic: review }]]);
    let d = deps();
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: 'Review it', topic: 'Review', callerTabId: 't-2' }, d.deps);
    expect(briefOf(d)).toMatchObject({ sender: 'session' });
    d = deps();
    await createTabForMcp({ projectId: 'p1', mode: 'chat', prompt: 'Have a look', callerTabId: 't-5' }, d.deps);
    expect(briefOf(d)).toMatchObject({ sender: 'session' });
    d = deps();
    await createTabForMcp({ projectId: 'p1', mode: 'terminal', prompt: 'npm run dev', callerTabId: 't-2' }, d.deps);
    expect(d.update).not.toHaveBeenCalled();
  });
});

describe('what a sub-pilot sends later (features/mcpTabSend.js)', () => {
  const TerminalManager = {
    pilotOf: (...a) => TM.pilotOf(...a),
    getTabByTabId: (tabId) => {
      const hit = [...terminalsState.get().terminals].find(([, td]) => td.tabId === tabId);
      return hit ? { id: hit[0], data: hit[1] } : null;
    },
  };
  const senderOf = (fromTab, toTab) => parseRelayed(framedFor('Next step', TerminalManager.getTabByTabId(toTab), fromTab, TerminalManager))[0].sender;

  test('is its pilot\'s word to the sessions it leads, another session\'s to the rest', () => {
    expect(senderOf('t-2', 't-3')).toBe('pilot');
    expect(senderOf('t-2', 't-4')).toBe('session');
    // The topic's pilot still pilots every session of its topic.
    expect(senderOf('t-1', 't-3')).toBe('pilot');
    expect(senderOf('t-1', 't-2')).toBe('pilot');
  });

  test('in a topic without a pilot, what it sends is a session\'s, even to a session it recorded as led', () => {
    seed([design(), mockup(), ticket()]);
    expect(senderOf('t-2', 't-3')).toBe('session');
  });

  test('the chat labels it as the session that opened it, not as the topic pilot', () => {
    const { relayedHtml } = require('../../src/renderer/ui/components/chat/relayedReports');
    const deps = { escapeHtml: (s) => String(s), renderMarkdown: (s) => s, t: (k) => k };
    const framedFrom = (fromTab) => framedFor('Next step', TerminalManager.getTabByTabId('t-3'), fromTab, TerminalManager);
    expect(relayedHtml(parseRelayed(framedFrom('t-2')), deps)).toContain('pilotReports.relayed.lead');
    expect(relayedHtml(parseRelayed(framedFrom('t-2')), deps)).not.toContain('pilotReports.relayed.pilot');
    expect(relayedHtml(parseRelayed(framedFrom('t-1')), deps)).toContain('pilotReports.relayed.pilot');
    // A sub-pilot's frame is still a pilot's frame for what reads it (PilotGuard PILOT_FRAME).
    expect(framedFrom('t-2')).toMatch(/^<session-message sender="pilot" lead="true" from="Design pass"/);
    expect(parseRelayed(framedFrom('t-2'))[0]).toMatchObject({ sender: 'pilot', lead: true });
    expect(parseRelayed(framedFrom('t-1'))[0]).not.toHaveProperty('lead');
    expect(parseRelayed(framedFrom('t-4'))[0]).not.toHaveProperty('lead');
  });
});

describe('reports (services/PilotReports.js)', () => {
  test('a session tells the sub-pilot that leads it when its work lands or waits on it, the topic pilot the rest', () => {
    expect(Reports.answerFor('t-3', { kind: 'done' })).toEqual({ ticket: '', pilot: 'Design pass', pilotTab: 't-2', ticketSession: false });
    expect(Reports.answerFor('t-3', { kind: 'ready' })).toEqual({ ticket: '', pilot: 'Design pass', pilotTab: 't-2', ticketSession: false });
    expect(Reports.answerFor('t-3', { kind: 'question' })).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-1', ticketSession: false });
    expect(Reports.answerFor('t-3', { kind: 'report' })).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-1', ticketSession: false });
    // Without a kind (whether it owes a word): the one that hears its done.
    expect(Reports.answerFor('t-3')).toEqual({ ticket: '', pilot: 'Design pass', pilotTab: 't-2', ticketSession: false });
    expect(Reports.answerFor('t-4')).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-1', ticketSession: false });
    expect(Reports.answerFor('t-2')).toEqual({ ticket: '', pilot: 'Checkout plan', pilotTab: 't-1', ticketSession: false });
  });

  test('in a topic without a pilot, nobody is reported to: not even the session that opened it', () => {
    seed([design(), mockup(), ticket()]);
    expect(Reports.answerFor('t-3')).toBeNull();
    expect(Reports.answerFor('t-4')).toBeNull();
  });

  test('its done goes straight to its lead, not to the topic pilot', () => {
    updateTerminal(3, { owesPilotSince: NOW - 30 * MIN });
    const res = Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Mockups 1/2 merged' } });
    expect(res).toMatchObject({ targetId: 2, sent: true });
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    expect(TM.sendToTab.mock.calls[0][0]).toBe('t-2');
    expect(parseRelayed(TM.sendToTab.mock.calls[0][1])[0]).toMatchObject({ kind: 'done', from: 'Mockups 1/2' });
    expect(getTerminal(3)).toMatchObject({ doneReportAt: expect.any(Number), owesPilotSince: null });
    // Told as its sub-pilot: the topic's plan is not its to hold.
    expect(TM.sendToTab.mock.calls[0][1]).toMatch(/against the brief you gave it/);
    expect(TM.sendToTab.mock.calls[0][1]).not.toMatch(/topic's plan/);
  });

  test('its ready goes to its lead too, told what it may do and what is its pilot\'s', () => {
    Reports.deliver({ tabId: 't-3', report: { kind: 'ready', title: 'PR open, green' } });
    expect(TM.sendToTab.mock.calls[0][0]).toBe('t-2');
    expect(TM.sendToTab.mock.calls[0][1]).toMatch(/review or merge it if your own brief gives you that, else report it to your pilot/);
  });

  test('found work lands as a card on the topic pilot, and a question holds the session on it: never on its lead', () => {
    Reports.deliver({ tabId: 't-3', report: { kind: 'report', title: 'Contrast too low on the warn chip' } });
    expect(getTerminal(1).pilotReports).toHaveLength(1);
    expect(getTerminal(2).pilotReports).toBeUndefined();
    Reports.deliver({ tabId: 't-3', report: { kind: 'question', title: 'Draw the share page first?' } });
    expect(getTerminal(3).onHold).toMatchObject({ kind: 'question', by: 't-1', byName: 'Checkout plan' });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).not.toContain('t-2');
  });

  test('once the topic pilot gave it work, the end of that goes to the topic pilot', () => {
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Flaky case fixed' } });
    expect(TM.sendToTab.mock.calls[0][0]).toBe('t-1');
    expect(TM.sendToTab.mock.calls[0][1]).toMatch(/topic's plan/);
  });

  test("the topic pilot writing anything at all, then its done: the pilot hears it, and its sub-pilot is told too", () => {
    // Its sub-pilot opened it; the topic's pilot only said "stand by", which
    // takes the end of its work over (no question was waiting on that message).
    const update = topics.ledByAfterMessage(getTerminal(1), getTerminal(3));
    expect(update).toEqual({ ...DESIGN_LEAD, yielded: true });
    updateTerminal(3, { ledBy: update });

    const res = Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Mockups 1/2 merged', details: '' } });
    expect(res).toMatchObject({ targetId: 1, sent: true });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-1', 't-2']);
    expect(TM.sendToTab.mock.calls[0][1]).toMatch(/topic's plan/);
    // The sub-pilot's copy: what came of the work it briefed, and that the
    // pilot takes the next step, so it does not start that step too.
    const copy = TM.sendToTab.mock.calls[1][1];
    expect(parseRelayed(copy)[0]).toMatchObject({ kind: 'done', from: 'Mockups 1/2', title: 'Mockups 1/2 merged' });
    expect(copy).toMatch(/It reported this to the topic's pilot \(Checkout plan\), which gave it work after your brief and takes the next step/);
    expect(copy).toMatch(/report your own part to your pilot once it is all in/);
    expect(TM.sendToTab.mock.calls[1][2]).toEqual({ background: true });
    // One toast, about the report itself.
    expect(require('../../src/renderer/ui/components/Toast').showToast).toHaveBeenCalledTimes(1);
  });

  test('its ready, taken over by the topic pilot, tells its sub-pilot not to act on it', () => {
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    Reports.deliver({ tabId: 't-3', report: { kind: 'ready', title: 'PR open, green', details: '' } });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-1', 't-2']);
    expect(TM.sendToTab.mock.calls[1][1]).toMatch(/It waits on the topic's pilot \(Checkout plan\).*do not review, merge or send it its next step yourself/);
  });

  test("its sub-pilot's copy waits on the sub-pilot's card while that one waits on the user, like any report", () => {
    seed([pilot(), design({ pendingPermission: { tool: 'AskUserQuestion' } }), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Flaky case fixed', details: '' } });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-1']);
    const held = getTerminal(2).pilotReports;
    expect(held).toHaveLength(1);
    expect(held[0]).toMatchObject({ kind: 'done', held: true, toLead: true, reportedTo: 'Checkout plan' });
    // Released once its prompt is settled, with the copy's wording.
    updateTerminal(2, { pendingPermission: null });
    Reports.releaseHeld();
    expect(TM.sendToTab.mock.calls.at(-1)[0]).toBe('t-2');
    expect(TM.sendToTab.mock.calls.at(-1)[1]).toMatch(/It reported this to the topic's pilot \(Checkout plan\)/);
    expect(getTerminal(2).pilotReports).toEqual([]);
  });

  test("its sub-pilot is told even when the topic pilot's chat could not take the report now (a card there)", () => {
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    TM.sendToTab.mockImplementation((tabId) => ({ ok: tabId !== 't-1' }));
    Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Flaky case fixed', details: '' } });
    expect(getTerminal(1).pilotReports).toEqual([expect.objectContaining({ kind: 'done', title: 'Flaky case fixed' })]);
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-1', 't-2']);
  });

  test('no copy for its question or found work, nor once its sub-pilot closed, nor when its sub-pilot heard it already', () => {
    seed([pilot(), design(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    Reports.deliver({ tabId: 't-3', report: { kind: 'question', title: 'Draw the share page first?', details: 'x' } });
    Reports.deliver({ tabId: 't-3', report: { kind: 'report', title: 'Contrast too low', details: 'x' } });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-1']);
    expect(getTerminal(2).pilotReports).toBeUndefined();
    TM.sendToTab.mockClear();
    seed([pilot(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Done', details: '' } });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-1']);
    TM.sendToTab.mockClear();
    seed();
    Reports.deliver({ tabId: 't-3', report: { kind: 'done', title: 'Done', details: '' } });
    expect(TM.sendToTab.mock.calls.map((c) => c[0])).toEqual(['t-2']);
  });

  test('once its lead closed, the topic pilot hears from it', () => {
    seed([pilot(), mockup()]);
    expect(Reports.answerFor('t-3')).toMatchObject({ pilot: 'Checkout plan' });
    Reports.deliver({ tabId: 't-3', report: { kind: 'ready', title: 'PR open, green' } });
    expect(TM.sendToTab.mock.calls[0][0]).toBe('t-1');
  });
});

describe('the Autopilot (services/AutopilotCrew.js)', () => {
  function store({ navigator = 'ask', groundCrew = null } = {}) {
    const s = A.emptyStore();
    const nav = s.defaults.agents.find((a) => a.id === 'navigator');
    nav.enabled = true;
    nav.mode = navigator;
    if (groundCrew) {
      const crew = s.defaults.agents.find((a) => a.id === 'ground-crew');
      crew.enabled = true;
      crew.mode = groundCrew;
    }
    autopilotState.set({ store: s, proposals: {}, handled: {} });
    return s;
  }
  const proposals = () => Object.values(autopilotState.get().proposals);

  // It owes its lead a word since its brief, and ended its turn long ago.
  const stalledMockup = () => mockup({ owesPilotSince: NOW - 50 * MIN, restedAt: NOW - 40 * MIN });

  test('a session that stopped without a word to its sub-pilot is the sub-pilot\'s to hear about, on its tab', async () => {
    // The topic pilot is busy elsewhere: that is not what the stall waits on.
    seed([pilot({ status: 'working' }), design(), stalledMockup(), ticket()]);
    store();
    await Crew.evaluate(NOW);
    const [p] = proposals().filter((x) => x.kind === A.STALL_KIND);
    expect(p).toMatchObject({ plan: { pilotId: 2, pilotName: 'Design pass', sessions: [expect.objectContaining({ tabId: 3, name: 'Mockups 1/2' })] } });
    expect(p.requestId).toMatch(/^stalled:tp1@s2:/);
    expect(Crew.proposalsForTab(2)).toContain(p);
    expect(Crew.proposalsForTab(3)).toContain(p);
    expect(Crew.proposalsForTab(4)).not.toContain(p);
  });

  test('in AUTO the sub-pilot is told, not the topic pilot', async () => {
    seed([pilot(), design(), stalledMockup()]);
    store({ navigator: 'auto' });
    await Crew.evaluate(NOW);
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    expect(TM.sendToTab.mock.calls[0][0]).toBe('t-2');
    expect(parseRelayed(TM.sendToTab.mock.calls[0][1])[0]).toMatchObject({ kind: 'stalled', from: 'Mockups 1/2' });
  });

  test('a session the topic pilot gave work to is the topic pilot\'s stall to hear about', async () => {
    seed([pilot(), design(), mockup({ owesPilotSince: NOW - 50 * MIN, restedAt: NOW - 40 * MIN, ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    store();
    await Crew.evaluate(NOW);
    const [p] = proposals().filter((x) => x.kind === A.STALL_KIND);
    expect(p.plan.pilotId).toBe(1);
  });

  test("the topic pilot's own stalls are told as before, under the same key", async () => {
    seed([pilot(), design(), mockup(), ticket({ owesPilotSince: NOW - 50 * MIN, restedAt: NOW - 40 * MIN })]);
    store();
    await Crew.evaluate(NOW);
    const [p] = proposals().filter((x) => x.kind === A.STALL_KIND);
    expect(p.plan.pilotId).toBe(1);
    expect(p.requestId).toMatch(/^stalled:tp1:[^@]+$/);
  });

  test('the Ground crew leaves a sub-pilot open while a session it leads is, and shows it what closes them', async () => {
    // Both reported their work done: by the crew's rule, both are finished.
    seed([pilot(), design({ doneReportAt: NOW - 20 * MIN }), mockup({ doneReportAt: NOW - 10 * MIN })]);
    store({ groundCrew: 'ask' });
    await Crew.evaluate(NOW);
    const [landed] = proposals().filter((x) => x.kind === 'landed');
    expect(landed.plan.sessions.map((s) => s.tabId)).toEqual([3]);
    expect(Crew.proposalsForTab(2)).toContain(landed);

    // Its session closed: the sub-pilot's own work is over too.
    seed([pilot(), design({ doneReportAt: NOW - 20 * MIN })]);
    Crew._reset();
    store({ groundCrew: 'ask' });
    await Crew.evaluate(NOW);
    expect(proposals().find((x) => x.kind === 'landed').plan.sessions.map((s) => s.tabId)).toEqual([2]);
  });
});

describe('kept across a restart (services/TerminalSessionService.js)', () => {
  const service = jest.requireActual('../../src/renderer/services/TerminalSessionService');
  const nodeFs = window.electron_nodeModules.fs;
  // The startup restore is over: a save before it would write nothing.
  service.setRestoreSettled();

  beforeEach(() => {
    nodeFs.writeFileSync.mockReset();
    nodeFs.renameSync.mockReset();
    nodeFs.readFileSync.mockReset();
    nodeFs.readFileSync.mockImplementation(() => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
  });

  test('the lead by its current conversation, and the cards a sub-pilot holds', () => {
    // The lead's conversation was handed off to a new one since the brief.
    seed([pilot(), design({ claudeSessionId: 's2-next', pilotReports: [{ id: 'r1', kind: 'report', title: 'Contrast' }] }), mockup()]);
    service.saveTerminalSessionsSync();
    const saved = JSON.parse(nodeFs.writeFileSync.mock.calls[0][1]).projects.p1.tabs;
    expect(saved[2].ledBy).toEqual({ tabId: 't-2', sessionId: 's2-next', name: 'Design pass' });
    expect(saved[1].pilotReports).toEqual([{ id: 'r1', kind: 'report', title: 'Contrast' }]);
    expect(saved[0]).not.toHaveProperty('ledBy');
  });

  test('whether the topic pilot took the end of its work over, with the lead or without it', () => {
    seed([pilot(), design({ claudeSessionId: 's2-next' }), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    service.saveTerminalSessionsSync();
    let saved = JSON.parse(nodeFs.writeFileSync.mock.calls[0][1]).projects.p1.tabs;
    expect(saved[2].ledBy).toEqual({ tabId: 't-2', sessionId: 's2-next', name: 'Design pass', yielded: true });
    nodeFs.writeFileSync.mockReset();
    seed([pilot(), mockup({ ledBy: { ...DESIGN_LEAD, yielded: true } })]);
    service.saveTerminalSessionsSync();
    saved = JSON.parse(nodeFs.writeFileSync.mock.calls[0][1]).projects.p1.tabs;
    expect(saved[1].ledBy).toEqual({ ...DESIGN_LEAD, yielded: true });
  });

  test('a lead that closed is kept as it was, for when its conversation comes back', () => {
    seed([pilot(), mockup()]);
    service.saveTerminalSessionsSync();
    const saved = JSON.parse(nodeFs.writeFileSync.mock.calls[0][1]).projects.p1.tabs;
    expect(saved[1].ledBy).toEqual(DESIGN_LEAD);
  });
});

describe('brought back on launch (renderer.js restore loop)', () => {
  // One project's turn of the startup restore loop, cut out of the shipped
  // source as tests/services/TerminalSessionService.test.js does.
  const nodePath = require('path');
  const ROOT = nodePath.join(__dirname, '..', '..');
  const SRC = require('fs').readFileSync(nodePath.join(ROOT, 'renderer.js'), 'utf8');
  const START = "// restoredIds[i] is the tab saved at tabs[i]: the split layout's indices.";
  const END = '// After the active tab: a restored split focuses its own pane.';
  const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;

  test('a restored session is led by its restored sub-pilot, though both have new tab ids', async () => {
    terminalsState.set({ terminals: new Map(), activeTerminal: null });
    const start = SRC.indexOf(START);
    const loop = new AsyncFunction(
      'saved', 'project', 'projectId', 'fileExists', 'TerminalManager', 'settingsState', 'terminalsState', 'require',
      SRC.slice(start, SRC.indexOf(END, start)) + '\nreturn restoredIds;'
    );
    let next = 200;
    const TerminalManager = {
      createTerminal: jest.fn(async (p, opts) => {
        const id = next++;
        const terminals = new Map(terminalsState.get().terminals);
        terminals.set(id, { project: p, mode: opts.mode, status: 'ready', name: opts.name, claudeSessionId: opts.resumeSessionId, tabId: `t-new-${id}` });
        terminalsState.set({ terminals });
        return id;
      }),
      setTabTopic: jest.fn((id, tp) => updateTerminal(id, { topic: tp })),
      setTopicPilot: jest.fn((id) => updateTerminal(id, { topicRole: 'pilot' })),
      // TerminalManager.restorePilot: the role, then the reports on its card.
      restorePilot: jest.fn((id, saved) => { if (saved.topic && saved.topicRole === 'pilot') updateTerminal(id, { topicRole: 'pilot' }); }),
      setTabPinned: jest.fn(),
      setActiveTerminal: jest.fn(),
    };
    const ids = await loop(
      { tabs: [
        { cwd: '/code/demo-app', mode: 'chat', name: 'Checkout plan', claudeSessionId: 's1', topic, topicRole: 'pilot' },
        { cwd: '/code/demo-app', mode: 'chat', name: 'Design pass', claudeSessionId: 's2', topic },
        { cwd: '/code/demo-app', mode: 'chat', name: 'Mockups 1/2', claudeSessionId: 's3', topic, ledBy: DESIGN_LEAD },
      ], activeTabIndex: 0 },
      project, 'p1', async () => true, TerminalManager, { get: () => ({ skipPermissions: false }) }, terminalsState,
      (rel) => require(nodePath.join(ROOT, rel)),
    );
    expect(getTerminal(ids[2]).ledBy).toEqual(DESIGN_LEAD);
    expect(topics.leadOf(terminalsState.get().terminals, ids[2])).toBe(ids[1]);
    expect(Reports.answerFor(`t-new-${ids[2]}`)).toMatchObject({ pilot: 'Design pass' });
  });
});
