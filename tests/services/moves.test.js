/**
 * "Your move": which column a topic or a lone session goes in, and why.
 *
 * The rule the board stands on is "the first column that applies": the
 * user's move before agents working, before pull requests waiting on others,
 * before rest. The tests below pin that order, and the two things that keep
 * the board honest: only a session's own overview gives it pull requests, and
 * a pull request two sessions share is counted once.
 */

const { sessionMove, buildCards, moveCount, sessionPrRows, topicActivity, topicRowRank } = require('../../src/renderer/services/dashboard/moves');

const project = { id: 'p1', name: 'acme', path: '/repo' };
const tab = (data = {}) => ({ project, mode: 'chat', status: 'ready', name: 'Tab', ...data });
const A = { id: 'a', name: 'Auth', color: 'blue' };

/** An overview as `git.sessionOverview` answers for a session that opened pull requests. */
const overview = (...prs) => ({
  isRepo: true,
  mode: 'session',
  workspaces: [],
  createdPrs: prs.map((pr) => ({ pullRequest: { repo: 'o/r', baseRef: 'main', checks: null, reviews: null, ...pr } })),
});
const pr = {
  ciFailed: { number: 1, url: 'https://x/1', state: 'open', checks: { total: 1, success: 0, failure: 1, pending: 0, failing: [{ name: 'test' }], running: [] } },
  ready: { number: 2, url: 'https://x/2', state: 'open', mergeableState: 'clean' },
  review: { number: 3, url: 'https://x/3', state: 'open', requestedReviewers: ['ada'] },
  merged: { number: 4, url: 'https://x/4', state: 'merged' },
};

describe('what a session asks of the user', () => {
  test('an error, a plan, a question, a permission, an answer, a result: the user moves', () => {
    expect(sessionMove(tab({ status: 'error' }))).toEqual({ column: 'you', reason: 'error' });
    expect(sessionMove(tab({ attention: 'error' }))).toEqual({ column: 'you', reason: 'error' });
    expect(sessionMove(tab({ pendingPermission: { tool: 'ExitPlanMode', since: 5 } }))).toMatchObject({ column: 'you', reason: 'plan', since: 5 });
    expect(sessionMove(tab({ pendingPermission: { tool: 'AskUserQuestion' } }))).toMatchObject({ reason: 'question' });
    expect(sessionMove(tab({ pendingPermission: { tool: 'Bash' } }))).toMatchObject({ reason: 'permission', tool: 'Bash' });
    expect(sessionMove(tab({ mode: 'terminal', attention: 'input' }))).toEqual({ column: 'you', reason: 'input' });
    expect(sessionMove(tab({ unseenResultAt: 9 }))).toEqual({ column: 'you', reason: 'result', since: 9 });
  });

  test('running is working, anything else is rest', () => {
    expect(sessionMove(tab({ status: 'working' }))).toEqual({ column: 'working' });
    expect(sessionMove(tab({ status: 'loading' }))).toEqual({ column: 'working' });
    expect(sessionMove(tab())).toEqual({ column: 'resting' });
  });

  test('something only the user can do is an action, named by its title', () => {
    const move = sessionMove(tab({ pendingPermission: { tool: 'mcp__claude-terminal__request_user_action', title: 'Create a Stripe key', since: 3 } }));
    expect(move).toMatchObject({ column: 'you', reason: 'action', title: 'Create a Stripe key', since: 3 });
  });

  test('a turn that ended with background work still running is at work, not at rest', () => {
    expect(sessionMove(tab({ backgroundTasks: 1 }))).toEqual({ column: 'working', background: true });
    // What it said meanwhile is a status: the result is not the user's move yet.
    expect(sessionMove(tab({ backgroundTasks: 2, unseenResultAt: 4 })).column).toBe('working');
    // The user's move still wins.
    expect(sessionMove(tab({ backgroundTasks: 1, pendingPermission: { tool: 'AskUserQuestion' } })).reason).toBe('question');
    expect(sessionMove(tab({ backgroundTasks: 0 }))).toEqual({ column: 'resting' });
  });

  test('a question outranks the result of the turn that asked it', () => {
    expect(sessionMove(tab({ pendingPermission: { tool: 'AskUserQuestion' }, unseenResultAt: 1 })).reason).toBe('question');
  });

  test('a plain shell, a type console and a file viewer are not sessions', () => {
    expect(sessionMove(tab({ mode: 'terminal', isBasic: true }))).toBeNull();
    expect(sessionMove(tab({ type: 'fivem' }))).toBeNull();
    expect(sessionMove(tab({ type: 'file' }))).toBeNull();
  });
});

describe('pull requests', () => {
  test("only a session's own overview gives it pull requests, never the project folder's", () => {
    expect(sessionPrRows(overview(pr.ready))).toHaveLength(1);
    expect(sessionPrRows({ isRepo: true, mode: 'project', pr: { pullRequest: pr.ready } })).toEqual([]);
    expect(sessionPrRows(null)).toEqual([]);
  });
});

describe('cards and columns', () => {
  const build = (entries, overviews = {}) =>
    buildCards(new Map(entries), (td) => overviews[td.claudeSessionId] || null);

  test("a topic's sessions make one card; a session outside topics makes its own", () => {
    const cards = build([
      [1, tab({ name: 'Login', topic: A })],
      [2, tab({ name: 'Signup', topic: A })],
      [3, tab({ name: 'Docs' })],
      [4, tab({ mode: 'terminal', isBasic: true })],
    ]);
    expect(cards.map((c) => [c.key, c.sessions])).toEqual([['topic:a', 2], ['tab:3', 1]]);
    expect(cards[0].topic).toEqual(A);
    expect(cards[0].title).toBe('Auth');
    expect(cards[1].title).toBe('Docs');
  });

  test("the user's move wins over a session of the same topic still working", () => {
    const [card] = build([
      [1, tab({ topic: A, status: 'working' })],
      [2, tab({ topic: A, pendingPermission: { tool: 'ExitPlanMode', since: 1 }, name: 'Signup' })],
    ]);
    expect(card.column).toBe('you');
    expect(card.working).toBe(1);
    expect(card.reasons).toEqual([expect.objectContaining({ kind: 'session', reason: 'plan', tabId: 2, tabName: 'Signup' })]);
  });

  test('working, then waiting on others, then rest', () => {
    expect(build([[1, tab({ status: 'working' })]])[0].column).toBe('working');
    expect(build([[1, tab({ claudeSessionId: 's' })]], { s: overview(pr.review) })[0].column).toBe('others');
    expect(build([[1, tab()]])[0].column).toBe('resting');
  });

  test('a red check and a pull request ready to merge are the user\'s move, most pressing first', () => {
    const [card] = build([[1, tab({ claudeSessionId: 's' })]], { s: overview(pr.ready, pr.ciFailed) });
    expect(card.column).toBe('you');
    expect(card.reasons.map((r) => r.verdict.code)).toEqual(['ciFailed', 'ready']);
    expect(card.reasons[0].pr).toEqual({ number: 1, url: 'https://x/1', title: '' });
  });

  test('a pull request that needs the user outranks a result to read, a plan outranks both', () => {
    const [card] = build([
      [1, tab({ topic: A, claudeSessionId: 's', unseenResultAt: 1 })],
      [2, tab({ topic: A, unseenResultAt: 2 })],
      [3, tab({ topic: A, pendingPermission: { tool: 'ExitPlanMode', since: 3 } })],
    ], { s: overview(pr.ready) });
    expect(card.reasons.map((r) => r.reason || r.verdict.code)).toEqual(['plan', 'ready', 'result', 'result']);
  });

  test('a pull request two sessions of a topic share is counted once', () => {
    const [card] = build(
      [[1, tab({ topic: A, claudeSessionId: 's1' })], [2, tab({ topic: A, claudeSessionId: 's2' })]],
      { s1: overview(pr.ciFailed), s2: overview(pr.ciFailed) },
    );
    expect(card.reasons).toHaveLength(1);
  });

  test('a topic whose pull requests are all merged rests, and says so', () => {
    const [card] = build([[1, tab({ topic: A, claudeSessionId: 's' })]], { s: overview(pr.merged) });
    expect(card.column).toBe('resting');
    expect(card.allMerged).toBe(true);
  });

  test("the user's cards come first, the longest wait first among equal reasons", () => {
    const cards = build([
      [1, tab({ status: 'working', name: 'busy' })],
      [2, tab({ pendingPermission: { tool: 'Bash', since: 200 }, name: 'late' })],
      [3, tab({ pendingPermission: { tool: 'Bash', since: 100 }, name: 'early' })],
      [4, tab({ status: 'error', name: 'broken' })],
    ]);
    expect(cards.map((c) => c.title)).toEqual(['broken', 'early', 'late', 'busy']);
    expect(moveCount(cards)).toBe(3);
  });
});

describe("a topic's activity, for its chip in the tab bar", () => {
  test('sessions counted, those waiting on the user apart from unread results, an error flagged', () => {
    const terminals = new Map([
      [1, tab({ status: 'working' })],
      [2, tab({ unseenResultAt: 5 })],
      [3, tab({ pendingPermission: { tool: 'AskUserQuestion' } })],
      [4, tab({ attention: 'error' })],
      [5, tab()],
      [6, tab({ isBasic: true })], // a plain shell is no session
    ]);
    expect(topicActivity(terminals, [1, 2, 3, 4, 5, 6, 7])).toEqual({ sessions: 5, waiting: 2, error: true, working: 1, unread: 1 });
    expect(topicActivity(terminals, [5])).toEqual({ sessions: 1, waiting: 0, error: false, working: 0, unread: 0 });
    expect(topicActivity(null, [1])).toEqual({ sessions: 0, waiting: 0, error: false, working: 0, unread: 0 });
  });

  test("a session's place in its topic's row reads like the chip: waiting, then unread, then the rest", () => {
    const terminals = new Map([
      [1, tab({ status: 'working' })],
      [2, tab({ unseenResultAt: 5 })],
      [3, tab({ pendingPermission: { tool: 'AskUserQuestion' } })],
      [4, tab({ attention: 'error' })],
      [5, tab({ pendingPermission: { tool: 'mcp__claude-terminal__request_user_action' } })],
      [6, tab()],
      [7, tab({ isBasic: true, attention: 'input' })], // a plain shell asks nothing
      [8, tab({ status: 'working', unseenResultAt: 5 })], // a new turn: nothing left to read
    ]);
    const ranks = [...terminals].map(([id, td]) => [id, topicRowRank(td)]);
    expect(ranks).toEqual([[1, 2], [2, 1], [3, 0], [4, 0], [5, 0], [6, 2], [7, 2], [8, 2]]);
    const a = topicActivity(terminals, [...terminals.keys()]);
    expect(ranks.filter(([, r]) => r === 0)).toHaveLength(a.waiting);
    expect(ranks.filter(([, r]) => r === 1)).toHaveLength(a.unread);
    expect(topicRowRank(undefined)).toBe(2);
  });
});

describe('a session on hold until a date (services/SessionWaits.js)', () => {
  const future = (days) => new Date(Date.now() + days * 86400e3).toISOString();

  test('waits on the calendar until then, ahead of an unread result; the user moves once it has come', () => {
    const at = future(7);
    expect(sessionMove(tab({ wait: { at, reason: 'window closes' }, unseenResultAt: 9 })))
      .toEqual({ column: 'resting', until: at, waitReason: 'window closes' });
    const past = new Date(Date.now() - 60e3).toISOString();
    expect(sessionMove(tab({ wait: { at: past, reason: 'window closes' } })))
      .toEqual({ column: 'you', reason: 'due', title: 'window closes', since: Date.parse(past) });
    // A turn running, a question: those still say more.
    expect(sessionMove(tab({ status: 'working', wait: { at: past } }))).toEqual({ column: 'working' });
    expect(sessionMove(tab({ pendingPermission: { tool: 'AskUserQuestion' }, wait: { at: future(1) } }))).toMatchObject({ reason: 'question' });
  });

  test('its card waits on others with the date, soonest first; a due one is a move', () => {
    const cards = buildCards(new Map([
      [1, tab({ name: 'later', wait: { at: future(9), reason: 'b' } })],
      [2, tab({ name: 'sooner', wait: { at: future(2), reason: 'a' } })],
      [3, tab({ name: 'due', wait: { at: new Date(Date.now() - 1000).toISOString(), reason: 'c' } })],
      [4, tab({ name: 'idle' })],
    ]));
    expect(cards.map((c) => [c.title, c.column])).toEqual([['due', 'you'], ['sooner', 'others'], ['later', 'others'], ['idle', 'resting']]);
    expect(cards[1].waiting).toEqual([{ kind: 'until', at: expect.any(String), reason: 'a', tabId: 2, tabName: 'sooner' }]);
    expect(cards[1].until).toBe(cards[1].waiting[0].at);
    expect(cards[0].reasons[0]).toMatchObject({ kind: 'session', reason: 'due', title: 'c' });
    expect(moveCount(cards)).toBe(1);
  });

  test("a due wait counts on its topic's chip as waiting on the user", () => {
    const terminals = new Map([[1, tab({ wait: { at: new Date(Date.now() - 1000).toISOString() } })], [2, tab({ wait: { at: future(3) } })]]);
    expect(topicActivity(terminals, [1, 2])).toEqual({ sessions: 2, waiting: 1, error: false, working: 0, unread: 0 });
  });
});

describe('a session another one put on hold (terminal/sessionHold.js)', () => {
  const held = { kind: 'hold', reason: 'A review reads its worktree', by: 'tab-pilot', byName: 'Pilot', at: 1000 };

  test('waits on its pilot, not on the user, even with a result nobody read', () => {
    expect(sessionMove(tab({ onHold: held, unseenResultAt: 9 }))).toEqual({ column: 'resting', onHold: held });
    // A turn running, background work, a question, an error still say more.
    expect(sessionMove(tab({ onHold: held, status: 'working' }))).toEqual({ column: 'working' });
    expect(sessionMove(tab({ onHold: held, backgroundTasks: 1 })).column).toBe('working');
    expect(sessionMove(tab({ onHold: held, pendingPermission: { tool: 'AskUserQuestion' } }))).toMatchObject({ reason: 'question' });
    expect(sessionMove(tab({ onHold: held, status: 'error' }))).toMatchObject({ reason: 'error' });
  });

  test('its card waits on others, named after the session, ahead of a dated wait', () => {
    const cards = buildCards(new Map([
      [1, tab({ name: 'dated', wait: { at: new Date(Date.now() + 86400e3).toISOString(), reason: 'a' } })],
      [2, tab({ name: 'held', onHold: held, unseenResultAt: 9 })],
    ]));
    expect(cards.map((c) => [c.title, c.column])).toEqual([['held', 'others'], ['dated', 'others']]);
    expect(cards[0].waiting).toEqual([{ kind: 'held', held, since: 1000, tabId: 2, tabName: 'held' }]);
    expect(moveCount(cards)).toBe(0);
  });

  test("it does not count on its topic's chip as waiting on the user nor as unread", () => {
    const terminals = new Map([[1, tab({ onHold: held, unseenResultAt: 9 })]]);
    expect(topicActivity(terminals, [1])).toEqual({ sessions: 1, waiting: 0, error: false, working: 0, unread: 0 });
    expect(topicRowRank(terminals.get(1))).toBe(2);
  });
});
