/**
 * "Your move": every Claude session, grouped by topic, sorted by who has to
 * act next.
 *
 * A card is a topic (terminal/topics.js) or, for a session outside any topic,
 * the session alone. It sits in exactly one column, the first that applies:
 *
 *   you      a session waits on the user (an error, a plan, a question,
 *            something only they can do, a permission, a result finished
 *            while they were elsewhere), or
 *            one of its pull requests needs them or is ready to merge
 *   working  a session is running
 *   others   its pull requests wait on someone else (review, CI, a base), or
 *            a session is on hold until a date (services/SessionWaits.js), or
 *            put on hold by its pilot, or waits for its answer
 *            (terminal/sessionHold.js)
 *   resting  nothing is going on
 *
 * The user's move comes first even while another session of the topic works:
 * that session will not unblock the one that waits.
 *
 * Everything here is read off the tabs (`attention`, `pendingPermission`,
 * `status`, `unseenResultAt`) and off the pull requests a session opened
 * (`git.sessionOverview`, verdicts from chat/sessionPrs.js), so it says
 * nothing a tab or a Git tab does not already say. Only a session's own
 * overview counts (`mode: 'session'`): the project folder's is shared by
 * every session of the project, and would give each of them its pull request.
 *
 * Pure: the board (ui/components/MoveBoard.js) reads and draws.
 */

'use strict';

const { listTopics, isClaudeSession, normalizeTopic } = require('../../ui/components/terminal/topics');
const { rowsOf } = require('../../ui/components/chat/sessionPrs');
const { isUserActionTool } = require('../../../shared/user-action');
const { isDue: isWaitDue } = require('../../../shared/session-wait');

const COLUMNS = ['you', 'working', 'others', 'resting'];

/** Why a session waits on the user, most pressing first. */
const SESSION_REASONS = ['error', 'plan', 'question', 'report', 'action', 'permission', 'input', 'due', 'result'];

/** Why a pull request needs the user, most pressing first; `ready` is a merge. */
const PR_REASONS = ['conflicts', 'ciFailed', 'changesRequested', 'behind', 'unpushed', 'unpublished', 'noPr', 'ready'];

/**
 * One order for every reason: a session blocked on the user, then a pull
 * request that needs them, then a result to read. An unread result asks the
 * least (nothing is stuck on it), and a card shows three reasons: two results
 * must not push a red check or a merge out of sight.
 */
const ORDER = [
  ...SESSION_REASONS.filter((r) => r !== 'result').map((r) => `session:${r}`),
  ...PR_REASONS.map((c) => `pr:${c}`),
  'session:result',
];

const rank = (reason) => {
  const i = ORDER.indexOf(reason.kind === 'session' ? `session:${reason.reason}` : `pr:${reason.verdict.code}`);
  return i < 0 ? ORDER.length : i;
};

/**
 * What one session asks of the user, or that it works or rests.
 * @param {Object} td a tab's entry in the terminals state
 * @returns {{ column: 'you'|'working'|'resting', reason?: string, tool?: string, since?: number }|null}
 *   null for a tab that is not a Claude session
 */
function sessionMove(td) {
  if (!isClaudeSession(td)) return null;
  if (td.status === 'error' || td.attention === 'error') return { column: 'you', reason: 'error' };
  const perm = td.pendingPermission;
  if (perm) {
    const reason = perm.tool === 'ExitPlanMode' ? 'plan'
      : perm.tool === 'AskUserQuestion' ? 'question'
        : isUserActionTool(perm.tool) ? 'action'
          : 'permission';
    return { column: 'you', reason, tool: perm.tool || null, title: perm.title || null, since: perm.since || null, requestId: perm.requestId || null };
  }
  // A pilot's sessions sent it reports (services/PilotReports.js): each waits
  // for the user to say what becomes of it, whatever the pilot is doing. A
  // held one is decided already and only waits for the pilot to be free.
  const reports = Array.isArray(td.pilotReports) ? td.pilotReports.filter((r) => !r?.held) : [];
  if (reports.length) return { column: 'you', reason: 'report', count: reports.length, since: Math.min(...reports.map((r) => r.at || Date.now())) };
  // A CLI tab says it waits (a permission dialog, a question) without saying which.
  if (td.attention === 'input') return { column: 'you', reason: 'input' };
  if (td.status === 'working' || td.status === 'loading') return { column: 'working' };
  // A turn that ended with work still running for it (a wait, a watcher, a
  // background agent): the session wakes when that work ends, so it is at
  // work, not at rest, and what it said meanwhile is a status, not a move.
  if (td.backgroundTasks > 0) return { column: 'working', background: true };
  // On hold until a date: the calendar's move until then, the user's once it
  // has come. Before an unread result: the last turn of a session that set a
  // wait says it waits, and the date is what the user needs to see.
  if (td.wait) {
    if (isWaitDue(td.wait)) return { column: 'you', reason: 'due', title: td.wait.reason || null, since: Date.parse(td.wait.at) || null };
    return { column: 'resting', until: td.wait.at, waitReason: td.wait.reason || '' };
  }
  // On hold by its pilot, or waiting for its answer: the pilot's move, not
  // the user's. Before an unread result for the same reason as a dated wait:
  // its last turn only says it holds.
  if (td.onHold) return { column: 'resting', onHold: td.onHold };
  if (td.unseenResultAt) return { column: 'you', reason: 'result', since: td.unseenResultAt };
  return { column: 'resting' };
}

/**
 * Where a session stands in its topic's row of sessions (TerminalManager),
 * read the way its chip reads it (topicActivity): 0 when it is blocked on the
 * user (an error, a plan, a question, an action, a permission, a report, a
 * date that has come: the chip's blinking mark), 1 when it finished a turn
 * nobody has read (the ring), 2 for the rest. Lowest first.
 * @param {Object} td a tab's entry in the terminals state
 * @returns {0|1|2}
 */
function topicRowRank(td) {
  const move = sessionMove(td);
  if (move?.column !== 'you') return 2;
  return move.reason === 'result' ? 1 : 0;
}

/**
 * What a topic's sessions are doing, for its chip in the tab bar: how many
 * there are, how many wait on the user (`error` when one of them failed),
 * how many work, and how many finished a turn nobody has read yet. The same
 * reading as the board's, so the chip and the board never disagree.
 * @param {Map<string|number, Object>} terminals the open tabs
 * @param {Array<string|number>} tabIds the topic's tabs
 * @returns {{ sessions: number, waiting: number, error: boolean, working: number, unread: number }}
 */
function topicActivity(terminals, tabIds) {
  const out = { sessions: 0, waiting: 0, error: false, working: 0, unread: 0 };
  for (const id of tabIds || []) {
    const move = sessionMove(terminals?.get(id));
    if (!move) continue;
    out.sessions++;
    if (move.column === 'working') out.working++;
    else if (move.column === 'you' && move.reason === 'result') out.unread++;
    else if (move.column === 'you') {
      out.waiting++;
      if (move.reason === 'error') out.error = true;
    }
  }
  return out;
}

/**
 * A session's pull request rows, when its overview is its own.
 * @param {Object|null|undefined} overview what `git.sessionOverview` answered
 */
function sessionPrRows(overview) {
  if (!overview || overview.mode !== 'session') return [];
  return rowsOf(overview);
}

/**
 * Every card, in column then priority order.
 * @param {Map<string|number, Object>} terminals the open tabs
 * @param {(td: Object) => Object|null} overviewOf a session's last overview, if read
 * @returns {Array<Object>}
 */
function buildCards(terminals, overviewOf = () => null) {
  const cards = [];
  const sessions = [];
  for (const [tabId, td] of terminals || []) {
    const move = sessionMove(td);
    if (move) sessions.push({ tabId, td, move });
  }

  const byTopic = new Map(listTopics(terminals).map((tp) => [tp.id, { topic: tp, sessions: [] }]));
  for (const s of sessions) {
    const topic = normalizeTopic(s.td.topic);
    const group = topic && byTopic.get(topic.id);
    if (group) group.sessions.push(s);
    else cards.push(card({ key: `tab:${s.tabId}`, topic: null, title: s.td.name || s.td.project?.name || '', sessions: [s] }, overviewOf));
  }
  for (const { topic, sessions: list } of byTopic.values()) {
    if (!list.length) continue;
    const { tabIds: _tabIds, ...stored } = topic;
    cards.push(card({ key: `topic:${topic.id}`, topic: stored, title: topic.name, sessions: list }, overviewOf));
  }
  return sortCards(cards);
}

function card({ key, topic, title, sessions }, overviewOf) {
  const reasons = [];
  let working = 0;
  for (const { tabId, td, move } of sessions) {
    if (move.column === 'working') working++;
    if (move.column === 'you') {
      reasons.push({ kind: 'session', reason: move.reason, tool: move.tool || null, title: move.title || null, since: move.since || null, requestId: move.requestId || null, ...(move.count ? { count: move.count } : {}), tabId, tabName: td.name || '' });
    }
  }

  // A pull request two sessions of the topic share is one row.
  const seen = new Set();
  const prRows = [];
  for (const { tabId, td } of sessions) {
    for (const row of sessionPrRows(overviewOf(td))) {
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      prRows.push({ ...row, tabId });
    }
  }
  for (const row of prRows) {
    if (row.verdict.group === 'action' || row.verdict.group === 'ready') {
      reasons.push({ kind: 'pr', verdict: row.verdict, pr: row.pr ? { number: row.pr.number, url: row.pr.url || null, title: row.pr.title || '' } : null, branch: row.ws?.branch || null, tabId: row.tabId, key: row.key });
    }
  }
  reasons.sort((a, b) => rank(a) - rank(b) || (a.since || Infinity) - (b.since || Infinity));

  // Sessions on hold until a date wait on the calendar, soonest first, after
  // the pull requests that wait on someone.
  const onHold = sessions.filter((s) => s.move.until)
    .map(({ tabId, td, move }) => ({ kind: 'until', at: move.until, reason: move.waitReason || '', tabId, tabName: td.name || '' }))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // Held by another session (its pilot): longest held first.
  const heldBy = sessions.filter((s) => s.move.onHold)
    .map(({ tabId, td, move }) => ({ kind: 'held', held: move.onHold, since: move.onHold.at || null, tabId, tabName: td.name || '' }))
    .sort((a, b) => (a.since || 0) - (b.since || 0));
  const waiting = [
    ...prRows.filter((r) => r.verdict.group === 'waiting')
      .map((r) => ({ kind: 'pr', verdict: r.verdict, pr: r.pr ? { number: r.pr.number, url: r.pr.url || null, title: r.pr.title || '' } : null, tabId: r.tabId, key: r.key })),
    ...heldBy,
    ...onHold,
  ];
  const waitingOnOthers = waiting.length;
  const prs = prRows.filter((r) => r.kind === 'pr');
  const column = reasons.length ? 'you' : working ? 'working' : waitingOnOthers ? 'others' : 'resting';
  const waitedSince = reasons.map((r) => r.since).filter(Boolean);

  return {
    key,
    topic,
    title,
    column,
    reasons,
    tabIds: sessions.map((s) => s.tabId),
    projects: [...new Set(sessions.map((s) => s.td.project?.name).filter(Boolean))],
    sessions: sessions.length,
    working,
    waitingOnOthers,
    waiting,
    prs: prs.length,
    // Every pull request merged or closed: what is left is closing the topic.
    allMerged: prs.length > 0 && prs.every((r) => r.verdict.group === 'done'),
    since: waitedSince.length ? Math.min(...waitedSince) : null,
    // The soonest date a session of the card waits for, if any.
    until: onHold.length ? onHold[0].at : null,
    lastActivityAt: Math.max(0, ...sessions.map((s) => Date.parse(s.td.lastActivityAt || '') || 0)),
  };
}

/**
 * Column order, then inside "you" the most pressing reason and the longest
 * wait first; elsewhere the latest activity first. Never the order the tabs
 * happened to be opened in.
 */
function sortCards(cards) {
  return cards.sort((a, b) => {
    const col = COLUMNS.indexOf(a.column) - COLUMNS.indexOf(b.column);
    if (col) return col;
    const first = a.column === 'you'
      ? rank(a.reasons[0]) - rank(b.reasons[0]) || (a.since || Infinity) - (b.since || Infinity)
      : a.column === 'others' && (a.until || b.until)
        // A dated wait comes back soonest first; one waiting on someone, before.
        ? (Date.parse(a.until || '') || 0) - (Date.parse(b.until || '') || 0)
        : (a.column === 'resting' && a.allMerged !== b.allMerged ? (a.allMerged ? -1 : 1) : b.lastActivityAt - a.lastActivityAt);
    // Ties: a topic (a grouping the user made) before a lone session, then by name.
    return first || (a.topic ? 0 : 1) - (b.topic ? 0 : 1) || a.title.localeCompare(b.title);
  });
}

/** How many cards wait on the user: the badge on the Dashboard tab and the dock. */
function moveCount(cards) {
  return cards.filter((c) => c.column === 'you').length;
}

module.exports = {
  COLUMNS,
  SESSION_REASONS,
  PR_REASONS,
  sessionMove,
  topicRowRank,
  topicActivity,
  sessionPrRows,
  buildCards,
  moveCount,
};
