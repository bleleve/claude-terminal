/**
 * "Agents waited on you": what counts as a wait, how a sleeping machine is
 * kept out of it, how the week compares, and the file that keeps it.
 */

const W = require('../../src/renderer/services/dashboard/waits');
const { weekStart, DAY_MS } = require('../../src/renderer/services/dashboard/briefing');

const project = { id: 'p1', name: 'acme', path: '/repo' };
const tab = (data = {}) => ({ project, mode: 'chat', status: 'ready', ...data });
const plan = { pendingPermission: { tool: 'ExitPlanMode' } };
const MIN = 60 * 1000;

describe('what a wait is', () => {
  test('a plan, a question, a permission or a CLI waiting for an answer', () => {
    expect(W.blockedOn(tab(plan))).toBe('plan');
    expect(W.blockedOn(tab({ pendingPermission: { tool: 'AskUserQuestion' } }))).toBe('question');
    expect(W.blockedOn(tab({ pendingPermission: { tool: 'Bash' } }))).toBe('permission');
    expect(W.blockedOn(tab({ mode: 'terminal', attention: 'input' }))).toBe('input');
  });

  test('not a result to read, nor an error, nor work', () => {
    expect(W.blockedOn(tab({ unseenResultAt: 1 }))).toBeNull();
    expect(W.blockedOn(tab({ status: 'error' }))).toBeNull();
    expect(W.blockedOn(tab({ status: 'working' }))).toBeNull();
    expect(W.blockedOn(tab({ mode: 'terminal', isBasic: true, attention: 'input' }))).toBeNull();
  });
});

describe('tracking', () => {
  const tabs = (entries) => new Map(entries);

  test('a wait opens when a tab blocks and ends when it is answered', () => {
    let r = W.trackWaits(new Map(), tabs([[1, tab(plan)]]), 1000);
    expect(r.closed).toEqual([]);
    expect(r.open.get(1)).toEqual({ kind: 'plan', projectId: 'p1', startedAt: 1000 });
    r = W.trackWaits(r.open, tabs([[1, tab()]]), 1000 + 3 * MIN, 1000);
    expect(r.closed).toEqual([{ kind: 'plan', projectId: 'p1', startedAt: 1000, endedAt: 1000 + 3 * MIN }]);
    expect(r.open.size).toBe(0);
  });

  test('a closed tab ends its wait; a new question after a plan is a new wait', () => {
    let r = W.trackWaits(new Map(), tabs([[1, tab(plan)], [2, tab(plan)]]), 0);
    r = W.trackWaits(r.open, tabs([[1, tab({ pendingPermission: { tool: 'AskUserQuestion' } })]]), MIN, 0);
    expect(r.closed.map((w) => w.kind)).toEqual(['plan', 'plan']);
    expect(r.open.get(1)).toMatchObject({ kind: 'question', startedAt: MIN });
  });

  test('a machine that slept: the wait stops at the last tick and starts again on waking', () => {
    let r = W.trackWaits(new Map(), tabs([[1, tab(plan)]]), 0);
    const lastTick = 2 * MIN;
    r = W.trackWaits(r.open, tabs([[1, tab(plan)]]), lastTick, 0);
    expect(r.closed).toEqual([]);
    const wake = lastTick + 8 * 60 * MIN;
    r = W.trackWaits(r.open, tabs([[1, tab(plan)]]), wake, lastTick);
    expect(r.closed).toEqual([{ kind: 'plan', projectId: 'p1', startedAt: 0, endedAt: lastTick }]);
    expect(r.open.get(1).startedAt).toBe(wake);
  });

  test('a gap under the threshold is just time passing', () => {
    let r = W.trackWaits(new Map(), tabs([[1, tab(plan)]]), 0);
    r = W.trackWaits(r.open, tabs([[1, tab(plan)]]), W.SUSPEND_GAP_MS, 0);
    expect(r.closed).toEqual([]);
    expect(r.open.get(1).startedAt).toBe(0);
  });

  test('quitting closes what still waits', () => {
    const open = new Map([[1, { kind: 'plan', projectId: 'p1', startedAt: 100 }]]);
    expect(W.closeAll(open, 500)).toEqual([{ kind: 'plan', projectId: 'p1', startedAt: 100, endedAt: 500 }]);
  });
});

describe('the log and the week', () => {
  // A Thursday at noon, local time.
  const now = new Date(2026, 11, 10, 12, 0, 0).getTime();
  const monday = weekStart(now);

  test('waits are summed per day: total, count, longest, by kind', () => {
    const log = { days: {} };
    W.addWait(log, { kind: 'plan', startedAt: now - 10 * MIN, endedAt: now - 5 * MIN });
    W.addWait(log, { kind: 'question', startedAt: now - 3 * MIN, endedAt: now });
    W.addWait(log, { kind: 'plan', startedAt: now, endedAt: now }); // nothing waited
    expect(Object.values(log.days)).toEqual([{ ms: 8 * MIN, count: 2, longestMs: 5 * MIN, byKind: { plan: 5 * MIN, question: 3 * MIN } }]);
  });

  test('this week so far against the same span of last week, open waits included', () => {
    const log = { days: {} };
    W.addWait(log, { kind: 'plan', startedAt: monday + 60 * MIN, endedAt: monday + 120 * MIN }); // this week: 60
    W.addWait(log, { kind: 'plan', startedAt: monday - 7 * DAY_MS + 60 * MIN, endedAt: monday - 7 * DAY_MS + 160 * MIN }); // last Monday: 100
    W.addWait(log, { kind: 'plan', startedAt: monday - DAY_MS - 300 * MIN, endedAt: monday - DAY_MS }); // last Sunday: outside the span
    const s = W.weekSummary(log, now, 20 * MIN);
    expect(s.ms).toBe(80 * MIN);
    expect(s.lastWeekMs).toBe(100 * MIN);
    expect(s.change).toBe(-20);
    expect(s.count).toBe(1);
  });

  test('no change figure when last week had no wait', () => {
    expect(W.weekSummary({ days: {} }, now).change).toBeNull();
  });

  test('days older than the keep window are dropped', () => {
    const log = { days: {} };
    W.addWait(log, { kind: 'plan', startedAt: now - (W.KEEP_DAYS + 2) * DAY_MS, endedAt: now - (W.KEEP_DAYS + 2) * DAY_MS + MIN });
    W.addWait(log, { kind: 'plan', startedAt: now - MIN, endedAt: now });
    W.prune(log, now);
    expect(Object.keys(log.days)).toHaveLength(1);
  });
});

describe('the file', () => {
  const nodeFs = window.electron_nodeModules.fs;
  let waitLog, terminalsState;

  beforeEach(() => {
    jest.resetModules();
    for (const fn of [nodeFs.existsSync, nodeFs.readFileSync, nodeFs.writeFileSync, nodeFs.renameSync, nodeFs.promises.writeFile, nodeFs.promises.rename]) fn.mockReset();
    nodeFs.promises.writeFile.mockResolvedValue();
    nodeFs.promises.rename.mockResolvedValue();
    waitLog = require('../../src/renderer/services/dashboard/waitLog');
    ({ terminalsState } = require('../../src/renderer/state/terminals.state'));
  });

  afterEach(() => waitLog._reset());

  const t0 = Date.now();
  const blockThenAnswer = () => {
    terminalsState.set({ terminals: new Map([[1, tab(plan)]]), activeTerminal: null });
    waitLog.step(t0);
    terminalsState.set({ terminals: new Map([[1, tab()]]), activeTerminal: null });
    waitLog.step(t0 + 2 * MIN);
  };

  test('absent: starts empty, then saves a finished wait through a temp file', async () => {
    nodeFs.existsSync.mockReturnValue(false);
    waitLog.start();
    blockThenAnswer();
    await waitLog.saveNow();
    const [tmp, json] = nodeFs.promises.writeFile.mock.calls[0];
    expect(tmp).toMatch(/agent-waits\.json\.tmp$/);
    expect(Object.values(JSON.parse(json).days)[0]).toMatchObject({ ms: 2 * MIN, count: 1 });
    expect(nodeFs.promises.rename).toHaveBeenCalledWith(tmp, tmp.replace(/\.tmp$/, ''));
  });

  test('present: what it holds is kept and added to', async () => {
    nodeFs.existsSync.mockReturnValue(true);
    const { dayKey } = require('../../src/renderer/services/dashboard/briefing');
    const lastWeek = dayKey(t0 - 7 * DAY_MS);
    nodeFs.readFileSync.mockReturnValue(JSON.stringify({ version: 1, days: { [lastWeek]: { ms: 5, count: 1, longestMs: 5, byKind: {} } } }));
    waitLog.start();
    blockThenAnswer();
    await waitLog.saveNow();
    const days = JSON.parse(nodeFs.promises.writeFile.mock.calls[0][1]).days;
    expect(days[lastWeek]).toEqual({ ms: 5, count: 1, longestMs: 5, byKind: {} });
    expect(days[dayKey(t0 + 2 * MIN)]).toMatchObject({ ms: 2 * MIN, count: 1 });
  });

  test('present but unreadable: nothing is ever written over it this session', async () => {
    nodeFs.existsSync.mockReturnValue(true);
    nodeFs.readFileSync.mockReturnValue('{"days": {');
    waitLog.start();
    blockThenAnswer();
    await waitLog.saveNow();
    // And at quit, with a wait still open, so the synchronous save has something to write.
    terminalsState.set({ terminals: new Map([[1, tab(plan)]]), activeTerminal: null });
    waitLog.step(t0 + 3 * MIN);
    waitLog.flushAtQuit(t0 + 5 * MIN);
    expect(nodeFs.promises.writeFile).not.toHaveBeenCalled();
    expect(nodeFs.writeFileSync).not.toHaveBeenCalled();
    expect(waitLog._state().loadFailed).toBe(true);
  });

  test('quitting counts a wait still open and writes synchronously', () => {
    nodeFs.existsSync.mockReturnValue(false);
    waitLog.start();
    terminalsState.set({ terminals: new Map([[1, tab(plan)]]), activeTerminal: null });
    waitLog.step(t0);
    waitLog.flushAtQuit(t0 + 4 * MIN);
    const json = nodeFs.writeFileSync.mock.calls[0][1];
    expect(Object.values(JSON.parse(json).days)[0]).toMatchObject({ ms: 4 * MIN, count: 1 });
    expect(nodeFs.promises.writeFile).not.toHaveBeenCalled();
  });

  test("the week's figure counts the waits still running", () => {
    nodeFs.existsSync.mockReturnValue(false);
    waitLog.start();
    terminalsState.set({ terminals: new Map([[1, tab(plan)]]), activeTerminal: null });
    waitLog.step(t0);
    expect(waitLog.summary(t0 + 3 * MIN).ms).toBe(3 * MIN);
  });
});
