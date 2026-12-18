/**
 * A topic that stalled (services/PilotStalls.js): its pilot waits on a
 * session it gave work to, and that session stopped without a word to it.
 * The Navigator tells the pilot (services/AutopilotCrew.js), proposed in ASK,
 * done in AUTO; and `pilot_report` has a `ready` case so a session can say
 * so itself. The tabs, the autopilot state and the relayed format are real;
 * TerminalManager, the toast, the board and the bridge are faked.
 */

jest.mock('../../src/renderer/ui/components/TerminalManager', () => ({
  pilotOf: jest.fn((topicId) => (topicId === 'tp1' ? 1 : null)),
  sendToTab: jest.fn(() => ({ ok: true })),
  revealTab: jest.fn(),
  closeTerminal: jest.fn(),
  listTopics: jest.fn(() => [{ id: 'tp1', name: 'Billing revamp', color: 'blue', tabIds: [1, 2, 3] }]),
}));
jest.mock('../../src/renderer/ui/components/Toast', () => ({ showToast: jest.fn() }));
jest.mock('../../src/renderer/ui/components/MoveBoard', () => ({ overviewOf: () => null, refreshOverviews: jest.fn().mockResolvedValue(0) }));
jest.mock('../../src/renderer/services/TerminalSessionService', () => ({ saveTerminalSessions: jest.fn() }));

const A = require('../../src/shared/autopilot');
const Stalls = require('../../src/renderer/services/PilotStalls');
const Crew = require('../../src/renderer/services/AutopilotCrew');
const Reports = require('../../src/renderer/services/PilotReports');
const { formatMessage, parseRelayed } = require('../../src/renderer/ui/components/chat/relayedReports');
const { suggestionHtml, proposalSummary } = require('../../src/renderer/ui/components/chat/autopilotSuggestion');
const { autopilotState } = require('../../src/renderer/state/autopilot.state');
const { terminalsState, getTerminal } = require('../../src/renderer/state/terminals.state');
const TM = require('../../src/renderer/ui/components/TerminalManager');
const { showToast } = require('../../src/renderer/ui/components/Toast');

const MIN = 60 * 1000;
const NOW = Date.UTC(2026, 11, 12, 21, 30);
const project = { id: 'p1', name: 'acme', path: '/code/acme' };
const topic = { id: 'tp1', name: 'Billing revamp', color: 'blue' };

/** A chat tab of the topic, resting since `restedAt`. */
function tab(id, extra = {}) {
  return [id, { project, mode: 'chat', status: 'ready', name: `Tab ${id}`, tabId: `t-${id}`, claudeSessionId: `s${id}`, topic, ...extra }];
}

/**
 * The real case, invented names: the pilot rested at 12:26 waiting for a
 * report; the session it briefed at 12:01 ended its turn at 13:04 on a
 * summary, and nothing ran since.
 */
const pilot = (extra = {}) => tab(1, { topicRole: 'pilot', name: 'Billing revamp', restedAt: NOW - 544 * MIN, ...extra });
const child = (extra = {}) => tab(2, { name: 'ENG-31 Retry policy', owesPilotSince: NOW - 569 * MIN, restedAt: NOW - 506 * MIN, ...extra });
const other = (extra = {}) => tab(3, { name: 'ENG-32 Invoice export', ...extra });

let api;

function setup({ tabs = [pilot(), child(), other()], mode = 'ask', enabled = true, log = [] } = {}) {
  const store = A.emptyStore();
  const nav = store.defaults.agents.find((a) => a.id === 'navigator');
  nav.enabled = enabled;
  nav.mode = mode;
  store.log = log;
  autopilotState.set({ store, proposals: {}, handled: {} });
  terminalsState.set({ terminals: new Map(tabs), activeTerminal: null });
  return store;
}

beforeEach(() => {
  jest.clearAllMocks();
  Crew._reset();
  Reports._reset();
  api = {
    autopilot: { crewRecord: jest.fn(), crewHandled: jest.fn() },
    chat: {
      pilotOwes: jest.fn(async () => {}),
      loadHistory: jest.fn(async () => ({
        success: true,
        messages: [
          { role: 'user', type: 'text', text: 'Pilot: your brief is in brief.md' },
          { role: 'assistant', type: 'tool_use', toolName: 'Bash' },
          { role: 'assistant', type: 'text', text: 'PR 87 is open and CI is green on its head, 4f1c2a9. I have not merged it.\n\n**What shipped**: the check.' },
          { role: 'assistant', type: 'tool_use', toolName: 'ToolSearch' },
        ],
      })),
    },
  };
  window.electron_api = api;
});

describe('the rule', () => {
  const stalled = (tabs, now = NOW) => Stalls.stalledIn(tabs, tabs.find(([, td]) => td.topicRole === 'pilot') || null, now).map(([id]) => id);

  test('a session that owes its pilot a word, ended a turn since and rests, with the pilot resting too', () => {
    expect(stalled([pilot(), child(), other()])).toEqual([2]);
  });

  test('not when something will wake it, or the user waits on it', () => {
    for (const extra of [
      { status: 'working' },
      { status: 'loading' },
      { pendingPermission: { requestId: 'r1' } },
      { backgroundTasks: 1 },
      { wait: { until: NOW + 60 * MIN } },
      { crons: [{ id: 'j1' }] },
      { onHold: { kind: 'hold', reason: 'Wait for the review' } },
    ]) {
      expect(stalled([pilot(), child(extra)])).toEqual([]);
    }
  });

  test('not while a session it opened or last wrote to is still at work: that one wakes it', () => {
    // A session that split its work over sessions of its own waits on them.
    const helper = (extra) => tab(4, { name: 'Helper', topic: null, status: 'working', ...extra });
    setup({ tabs: [pilot(), child(), helper({ openedBy: 't-2' })] });
    expect(stalled([pilot(), child()])).toEqual([]);
    setup({ tabs: [pilot(), child(), helper({ briefedBy: 't-2', status: 'ready', backgroundTasks: 1 })] });
    expect(stalled([pilot(), child()])).toEqual([]);
    // At rest, it sends nothing more; and one another session opened says nothing.
    setup({ tabs: [pilot(), child(), helper({ openedBy: 't-2', status: 'ready' })] });
    expect(stalled([pilot(), child()])).toEqual([2]);
    setup({ tabs: [pilot(), child(), helper({ openedBy: 't-3' })] });
    expect(stalled([pilot(), child()])).toEqual([2]);
  });

  test('not while the pilot is at work, waits on the user, waits for a date or is held', () => {
    for (const extra of [
      { status: 'working' },
      { pendingPermission: { requestId: 'r2' } },
      { wait: { until: NOW + MIN } },
      { onHold: { kind: 'hold', reason: 'Wait for the review' } },
    ]) {
      expect(stalled([pilot(extra), child()])).toEqual([]);
    }
  });

  test('a pilot holding a watcher is told all the same, once the session has stayed still ten minutes', () => {
    // A pilot that chains background watchers is never without one: the rule
    // used to wait for it to have none, and so never ran for its topic.
    for (const extra of [{ backgroundTasks: 2 }, { crons: [{ id: 'j1' }] }]) {
      expect(stalled([pilot(extra), child()])).toEqual([2]);
      // Its watcher may cover the session: left the time to wake the pilot first.
      expect(stalled([pilot(extra), child({ restedAt: NOW - 9 * MIN })])).toEqual([]);
      expect(stalled([pilot(extra), child({ restedAt: NOW - Stalls.STALL_WATCHED_MS })])).toEqual([2]);
    }
    // Without one, two minutes are enough.
    expect(stalled([pilot(), child({ restedAt: NOW - 3 * MIN })])).toEqual([2]);
  });

  test('not when it owes nothing: never asked, or it reported since', () => {
    expect(stalled([pilot(), child({ owesPilotSince: null })])).toEqual([]);
    // Asked again after its last turn ended: that turn has not come yet.
    expect(stalled([pilot(), child({ owesPilotSince: NOW - 10 * MIN, restedAt: NOW - 20 * MIN })])).toEqual([]);
  });

  test('not when an agent saw it come to rest: a pilot waiting on it with tab_wait knows', () => {
    // A wait that returned on an earlier rest says nothing of this one.
    expect(stalled([pilot(), child({ agentSawAt: NOW - 507 * MIN })])).toEqual([2]);
    expect(stalled([pilot(), child({ agentSawAt: NOW - 506 * MIN })])).toEqual([]);
  });

  test('only once both have stayed still for two minutes', () => {
    expect(stalled([pilot(), child({ restedAt: NOW - MIN })])).toEqual([]);
    expect(stalled([pilot({ restedAt: NOW - MIN }), child()])).toEqual([]);
    expect(stalled([pilot(), child({ restedAt: NOW - Stalls.STALL_MS })])).toEqual([2]);
    // Restored after a restart, the pilot has had no turn since: it rests from before.
    expect(stalled([pilot({ restedAt: undefined }), child()])).toEqual([2]);
  });

  test('chat sessions only, and never without a pilot', () => {
    expect(stalled([pilot(), child({ mode: 'terminal' })])).toEqual([]);
    expect(Stalls.stalledIn([child()], null, NOW)).toEqual([]);
  });
});

describe('who owes the pilot a word', () => {
  beforeEach(() => setup({ tabs: [pilot(), tab(2, { name: 'ENG-31 Retry policy' })] }));

  test('a brief or a message framed as the pilot\'s, from outside the composer', () => {
    Stalls.noteMessage(2, formatMessage({ text: 'Fix F1 to F3, report when CI is green.', sender: 'pilot', from: 'Billing revamp', tab: 't-1' }), { fromOutside: true });
    expect(getTerminal(2).owesPilotSince).toEqual(expect.any(Number));
  });

  test('not another session\'s message, nor the Mechanic\'s prompt', () => {
    Stalls.noteMessage(2, formatMessage({ text: 'Rebase on mine.', sender: 'session', from: 'ENG-32 Invoice export' }), { fromOutside: true });
    Stalls.noteMessage(2, 'The check "lint" fails on #41: fix it.', { fromOutside: true });
    expect(getTerminal(2).owesPilotSince).toBeFalsy();
  });

  test('main hears what only the renderer decides: a ticket handed out owes, the user taking over settles; a pilot\'s message it reads itself', () => {
    // Told as it is queued, the pilot's message would make the turn running
    // owe a word on a message it has not read: main marks it as it is read.
    Stalls.noteMessage(2, formatMessage({ text: 'Review PR 87.', sender: 'pilot', from: 'Billing revamp', tab: 't-1' }), { fromOutside: true });
    expect(api.chat.pilotOwes).not.toHaveBeenCalled();
    Stalls.noteMessage(2, 'where are you at?');
    expect(api.chat.pilotOwes).toHaveBeenLastCalledWith({ tabId: 't-2', owes: false });
    Stalls.owe(2);
    expect(api.chat.pilotOwes).toHaveBeenLastCalledWith({ tabId: 't-2', owes: true });
    api.chat.pilotOwes.mockClear();
    // Nothing owed, nothing to say.
    Stalls.answered(1);
    expect(api.chat.pilotOwes).not.toHaveBeenCalled();
  });

  test('its pilot stopping settles every session of the topic, here and in main', () => {
    setup({ tabs: [pilot(), tab(2, { owesPilotSince: NOW }), tab(3, { owesPilotSince: NOW }), tab(4, { topic: null, owesPilotSince: NOW })] });
    Stalls.settleTopic('tp1');
    expect(getTerminal(2).owesPilotSince).toBeNull();
    expect(getTerminal(3).owesPilotSince).toBeNull();
    expect(api.chat.pilotOwes).toHaveBeenCalledWith({ tabId: 't-3', owes: false });
    // Another topic's session, or none, keeps what it owes.
    expect(getTerminal(4).owesPilotSince).toBe(NOW);
  });

  test('the user typing into it makes it theirs; a report or the Navigator\'s word settles it', () => {
    Stalls.owe(2, NOW);
    Stalls.noteMessage(2, 'tu en es où ?', { fromOutside: false });
    expect(getTerminal(2).owesPilotSince).toBeNull();
    Stalls.owe(2, NOW);
    Stalls.answered(2);
    expect(getTerminal(2).owesPilotSince).toBeNull();
  });

  test('an agent\'s tab_wait that returns on its rest is noted; a timeout or another status is not', () => {
    Stalls.sawRest('t-2', 'awaiting_permission');
    Stalls.sawRest('t-2', null);
    expect(getTerminal(2).agentSawAt).toBeUndefined();
    Stalls.sawRest('t-2', 'idle');
    expect(getTerminal(2).agentSawAt).toEqual(expect.any(Number));
  });

  test('kept across a restart, only for a session that owes it', () => {
    expect(Stalls.saved(getTerminal(2))).toBeNull();
    const saved = Stalls.saved({ owesPilotSince: 10, restedAt: 20, agentSawAt: 5 });
    expect(JSON.parse(JSON.stringify(saved))).toEqual({ since: 10, restedAt: 20, sawAt: 5 });
    Stalls.restore(2, saved);
    expect(getTerminal(2)).toMatchObject({ owesPilotSince: 10, restedAt: 20, agentSawAt: 5 });
    // Main starts a run with no mark: it hears that the restored session still owes a word.
    expect(api.chat.pilotOwes).toHaveBeenCalledWith({ tabId: 't-2', owes: true });
    Stalls.restore(2, { since: 'garbage' });
    expect(getTerminal(2).owesPilotSince).toBe(10);
  });
});

describe('what the pilot reads', () => {
  test('one folded report per session: who, how long ago, its last words quoted, one line on what to do', () => {
    const text = Stalls.messageFor([{ name: 'ENG-31 Retry policy', tab: 't-2', restedAt: NOW - 506 * MIN, excerpt: 'PR 87 is open and CI is green.\nI have not merged it.' }], NOW);
    expect(text).toContain('<pilot-report kind="stalled" from="ENG-31 Retry policy" tab="t-2">');
    expect(text).toContain('It ended its turn 8 h 26 ago without reporting to you');
    expect(text).toContain('> PR 87 is open and CI is green.\n> I have not merged it.');
    // Out of the quote: a blank line ends it, or markdown carries the instruction into it.
    expect(text).toContain('> I have not merged it.\n\nTake the next step: send it what to do with tab_send');
    const [r] = parseRelayed(text);
    expect(r).toMatchObject({ kind: 'stalled', from: 'ENG-31 Retry policy' });
  });

  test('its last words come from its transcript: the last text it wrote, cut short', async () => {
    expect(await Stalls.lastWords(child()[1])).toBe('PR 87 is open and CI is green on its head, 4f1c2a9. I have not merged it.\n\n**What shipped**: the check.');
    expect(api.chat.loadHistory).toHaveBeenCalledWith({ projectPath: '/code/acme', sessionId: 's2', limit: 40 });
    api.chat.loadHistory.mockResolvedValueOnce({ success: true, messages: [{ role: 'assistant', type: 'text', text: 'x'.repeat(2000) }] });
    expect((await Stalls.lastWords(child()[1])).length).toBe(800);
    api.chat.loadHistory.mockRejectedValueOnce(new Error('gone'));
    expect(await Stalls.lastWords(child()[1])).toBe('');
  });
});

describe('the Navigator', () => {
  test('in ASK: proposed once, on the topic, the pilot and the session, naming who stopped and what it said last', async () => {
    setup();
    await Crew.evaluate(NOW);
    await Crew.evaluate(NOW);
    const p = Crew.stallForTopic('tp1');
    expect(p).toMatchObject({ kind: 'stalled', status: 'ready', proposal: { decision: 'relay', topic: 'Billing revamp', topicId: 'tp1', sessions: ['ENG-31 Retry policy'] } });
    expect(Crew.proposalsForTab(1)).toContain(p);
    expect(Crew.proposalsForTab(2)).toContain(p);
    expect(Crew.proposalsForTab(3)).not.toContain(p);
    expect(api.autopilot.crewRecord).toHaveBeenCalledTimes(1);
    expect(api.autopilot.crewRecord.mock.calls[0][0]).toMatchObject({ agentId: 'navigator', outcome: 'proposed', entry: { kind: 'stalled', tabId: 't-2', subject: 'Billing revamp' } });
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(proposalSummary(p)).toBe('Tell the pilot who stopped without reporting: “ENG-31 Retry policy”');
    const html = suggestionHtml(p);
    expect(html).toContain('Last message from “ENG-31 Retry policy”: PR 87 is open and CI is green on its head, 4f1c2a9. I have not merged it.');
    expect(html).toContain('autopilot-confirm');
  });

  test('Confirm tells the pilot in the background, settles it, and says so', async () => {
    setup();
    await Crew.evaluate(NOW);
    const p = Crew.stallForTopic('tp1');
    expect(await Crew.confirm(p.requestId)).toBe(true);
    const [tabId, text, opts] = TM.sendToTab.mock.calls[0];
    expect(tabId).toBe('t-1');
    expect(opts).toEqual({ background: true });
    expect(text).toContain('<pilot-report kind="stalled" from="ENG-31 Retry policy" tab="t-2">');
    expect(text).toContain('> PR 87 is open and CI is green');
    expect(getTerminal(2).owesPilotSince).toBeNull();
    expect(Crew.stallForTopic('tp1')).toBeNull();
    expect(api.autopilot.crewRecord).toHaveBeenLastCalledWith(expect.objectContaining({ outcome: 'unchanged', key: p.requestId }));
    expect(showToast.mock.calls[0][0].title).toBe('Navigator told the pilot who stopped: “ENG-31 Retry policy”');
    // Told once: the same state is not proposed again.
    await Crew.evaluate(NOW + MIN);
    expect(Crew.stallForTopic('tp1')).toBeNull();
  });

  test('Confirm after the pilot moved sends nothing, and the proposal goes on the next pass', async () => {
    setup();
    await Crew.evaluate(NOW);
    const p = Crew.stallForTopic('tp1');
    terminalsState.set({ terminals: new Map([pilot({ status: 'working' }), child(), other()]) });
    expect(await Crew.confirm(p.requestId)).toBe(false);
    expect(TM.sendToTab).not.toHaveBeenCalled();
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).toBeNull();
  });

  test('Dismiss keeps it from coming back in that state; a new rest is a new state', async () => {
    setup();
    await Crew.evaluate(NOW);
    expect(Crew.dismiss(Crew.stallForTopic('tp1').requestId)).toBe(true);
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).toBeNull();
    terminalsState.set({ terminals: new Map([pilot(), child({ restedAt: NOW - 3 * MIN }), other()]) });
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).not.toBeNull();
  });

  test('in AUTO: told at once, logged as done alone, within the hourly cap', async () => {
    setup({ mode: 'auto' });
    await Crew.evaluate(NOW);
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    expect(api.autopilot.crewHandled).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'navigator', kind: 'stalled', proposal: expect.objectContaining({ decision: 'relay' }) }));
    expect(Crew.stallForTopic('tp1')).toBeNull();

    Crew._reset();
    TM.sendToTab.mockClear();
    const log = Array.from({ length: A.AUTO_CAP_PER_HOUR }, (_, i) => ({ at: Date.now() - i * 1000, projectId: 'p1', agentId: 'navigator', kind: 'question', proposal: null }));
    setup({ mode: 'auto', log });
    await Crew.evaluate(NOW);
    expect(TM.sendToTab).not.toHaveBeenCalled();
    expect(Crew.stallForTopic('tp1').held).toEqual({ reason: 'cap', cap: A.AUTO_CAP_PER_HOUR });
  });

  test('in AUTO, a pilot waiting on a background watcher is told too', async () => {
    setup({ mode: 'auto', tabs: [pilot({ backgroundTasks: 1 }), child(), other()] });
    await Crew.evaluate(NOW);
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    expect(TM.sendToTab.mock.calls[0][0]).toBe('t-1');
    expect(getTerminal(2).owesPilotSince).toBeNull();
  });

  test('Confirm reaches a pilot that holds a scheduled job', async () => {
    setup({ tabs: [pilot({ crons: [{ id: 'j1' }] }), child(), other()] });
    await Crew.evaluate(NOW);
    expect(await Crew.confirm(Crew.stallForTopic('tp1').requestId)).toBe(true);
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
  });

  test('every session the pilot waits on, in one message: one turn of the pilot', async () => {
    setup({ mode: 'auto', tabs: [pilot(), child(), other({ owesPilotSince: NOW - 60 * MIN, restedAt: NOW - 30 * MIN })] });
    await Crew.evaluate(NOW);
    expect(TM.sendToTab).toHaveBeenCalledTimes(1);
    const text = TM.sendToTab.mock.calls[0][1];
    expect(parseRelayed(text).map((r) => r.from)).toEqual(['ENG-31 Retry policy', 'ENG-32 Invoice export']);
  });

  test('nothing with the Navigator off, off shift, or without a stall', async () => {
    setup({ enabled: false });
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).toBeNull();

    const store = setup();
    autopilotState.set({ store: { ...store, onShift: false } });
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).toBeNull();

    setup({ tabs: [pilot(), child({ backgroundTasks: 1 })] });
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).toBeNull();
    expect(api.autopilot.crewRecord).not.toHaveBeenCalled();
  });

  test('the proposal leaves once the session moves again', async () => {
    setup();
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).not.toBeNull();
    terminalsState.set({ terminals: new Map([pilot(), child({ status: 'working' }), other()]) });
    await Crew.evaluate(NOW);
    expect(Crew.stallForTopic('tp1')).toBeNull();
  });
});

describe('pilot_report ready', () => {
  beforeEach(() => setup({ tabs: [pilot(), child(), other()] }));

  test('handed straight to the pilot, settles what the session owed, and does not mark it finished', () => {
    const res = Reports.deliver({ tabId: 't-2', report: { kind: 'ready', title: 'PR 87 is ready for review', details: 'Not merged, as the brief says.', prs: ['https://github.com/acme/web/pull/87'], proof: 'head 4f1c2a9, 15 checks green' } });
    expect(res).toMatchObject({ targetId: 1, sent: true });
    const [tabId, text] = TM.sendToTab.mock.calls[0];
    expect(tabId).toBe('t-1');
    expect(text).toContain('<pilot-report kind="ready" from="ENG-31 Retry policy" tab="t-2" title="PR 87 is ready for review">');
    expect(text).toContain('PR: https://github.com/acme/web/pull/87');
    expect(text).toContain('Proof: head 4f1c2a9, 15 checks green');
    expect(text).toContain('It waits on you');
    expect(parseRelayed(text)[0].kind).toBe('ready');
    expect(getTerminal(2).owesPilotSince).toBeNull();
    expect(getTerminal(2).doneReportAt).toBeUndefined();
    expect(showToast.mock.calls[0][0].title).toBe('ENG-31 Retry policy is ready: Billing revamp takes it from there');
  });

  test('a done or ready report marks that the pilot has this turn\'s result; a question or found work does not', () => {
    Reports.deliver({ tabId: 't-2', report: { kind: 'report', title: 'parseDate is off by one', details: 'src/date.js:40' } });
    expect(getTerminal(2).reportedAt).toBeUndefined();
    Reports.deliver({ tabId: 't-2', report: { kind: 'ready', title: 'PR 87 is ready for review' } });
    expect(getTerminal(2).reportedAt).toEqual(expect.any(Number));
  });

  test('a done report or a question settles it too; found work does not', () => {
    Reports.deliver({ tabId: 't-2', report: { kind: 'report', title: 'parseDate is off by one', details: 'src/date.js:40' } });
    expect(getTerminal(2).owesPilotSince).toEqual(expect.any(Number));
    Reports.deliver({ tabId: 't-2', report: { kind: 'question', title: 'Which runtime first?', details: 'A or B' } });
    expect(getTerminal(2).owesPilotSince).toBeNull();
  });
});
