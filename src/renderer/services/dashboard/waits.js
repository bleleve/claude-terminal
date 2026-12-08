/**
 * How long Claude sessions waited on the user: the "agents waited on you"
 * figure of the dashboard's week.
 *
 * A session waits when it is blocked on the user: a plan to approve, a
 * question, something only the user can do, a permission, a CLI waiting
 * for an answer (the reasons the "your move" board calls blocking,
 * services/dashboard/moves.js). A result
 * nobody has read is not counted: nothing is stuck on it. Nor is an error:
 * that session stopped, it does not wait.
 *
 * The tracker is fed snapshots of the tabs and turns their changes into
 * finished waits. A machine asleep is not a user keeping an agent waiting:
 * when two snapshots are further apart than SUSPEND_GAP_MS (the renderer
 * ticks every minute even when hidden), the open waits end at the earlier
 * one and start again at the later one.
 *
 * Waits are kept per day, summed: the week figure needs nothing finer, and
 * a log of every wait would grow without bound for a number read once.
 *
 * Pure: services/dashboard/waitLog.js holds the state, the file and the timer.
 */

'use strict';

const { sessionMove } = require('./moves');
const { weekStart, dayKey, DAY_MS } = require('./briefing');

const BLOCKING = ['plan', 'question', 'action', 'permission', 'input'];
const SUSPEND_GAP_MS = 5 * 60 * 1000;
const KEEP_DAYS = 120;

/** What a tab is blocked on, or null when it does not wait on the user. */
function blockedOn(td) {
  const move = sessionMove(td);
  return move?.column === 'you' && BLOCKING.includes(move.reason) ? move.reason : null;
}

/**
 * Compare the open waits with the tabs as they are now.
 *
 * @param {Map<string|number, { kind: string, projectId: string|null, startedAt: number }>} open
 * @param {Map<string|number, Object>} terminals
 * @param {number} now
 * @param {number|null} lastTickAt the previous snapshot, to spot a machine that slept
 * @returns {{ open: Map, closed: Array<{ kind: string, projectId: string|null, startedAt: number, endedAt: number }> }}
 */
function trackWaits(open, terminals, now, lastTickAt = null) {
  const closed = [];
  const next = new Map();
  const asleep = lastTickAt != null && now - lastTickAt > SUSPEND_GAP_MS;

  const blocked = new Map();
  for (const [tabId, td] of terminals || []) {
    const kind = blockedOn(td);
    if (kind) blocked.set(tabId, { kind, projectId: td.parentProjectId || td.project?.id || null });
  }

  for (const [tabId, wait] of open) {
    const current = blocked.get(tabId);
    const end = asleep ? lastTickAt : now;
    if (!current || current.kind !== wait.kind || asleep) {
      if (end > wait.startedAt) closed.push({ ...wait, endedAt: end });
      continue;
    }
    next.set(tabId, wait);
  }
  for (const [tabId, b] of blocked) {
    if (!next.has(tabId)) next.set(tabId, { ...b, startedAt: now });
  }
  return { open: next, closed };
}

/** Close every open wait at `at` (the app quitting). */
function closeAll(open, at) {
  return [...open.values()].filter((w) => at > w.startedAt).map((w) => ({ ...w, endedAt: at }));
}

/**
 * Add a finished wait to the log, on the day it ended.
 * @param {{ version?: number, days?: Object }} log
 */
function addWait(log, wait) {
  const ms = wait.endedAt - wait.startedAt;
  if (!(ms > 0)) return log;
  const days = log.days || (log.days = {});
  const day = days[dayKey(wait.endedAt)] || (days[dayKey(wait.endedAt)] = { ms: 0, count: 0, longestMs: 0, byKind: {} });
  day.ms += ms;
  day.count += 1;
  day.longestMs = Math.max(day.longestMs, ms);
  day.byKind[wait.kind] = (day.byKind[wait.kind] || 0) + ms;
  return log;
}

/** Drop the days older than KEEP_DAYS. */
function prune(log, now = Date.now()) {
  const oldest = dayKey(now - KEEP_DAYS * DAY_MS);
  for (const key of Object.keys(log.days || {})) if (key < oldest) delete log.days[key];
  return log;
}

function sumDays(log, fromMs, toMs) {
  const from = dayKey(fromMs);
  const to = dayKey(toMs);
  const total = { ms: 0, count: 0, longestMs: 0 };
  for (const [key, day] of Object.entries(log.days || {})) {
    if (key < from || key > to) continue;
    total.ms += day.ms || 0;
    total.count += day.count || 0;
    total.longestMs = Math.max(total.longestMs, day.longestMs || 0);
  }
  return total;
}

/**
 * This week so far, and the same span of last week (Monday to the same
 * weekday): a whole last week against three days of this one would read as a
 * fall every Monday.
 * @param {Object} log
 * @param {number} now
 * @param {number} openMs waits still running, counted in this week
 */
function weekSummary(log, now = Date.now(), openMs = 0) {
  const start = weekStart(now);
  const thisWeek = sumDays(log, start, now);
  const lastWeek = sumDays(log, start - 7 * DAY_MS, now - 7 * DAY_MS);
  const ms = thisWeek.ms + openMs;
  return {
    ms,
    count: thisWeek.count,
    longestMs: thisWeek.longestMs,
    lastWeekMs: lastWeek.ms,
    // Null when last week had none: a change from nothing is not a percentage.
    change: lastWeek.ms > 0 ? Math.round(((ms - lastWeek.ms) / lastWeek.ms) * 100) : null,
  };
}

module.exports = {
  BLOCKING,
  SUSPEND_GAP_MS,
  KEEP_DAYS,
  blockedOn,
  trackWaits,
  closeAll,
  addWait,
  prune,
  weekSummary,
};
