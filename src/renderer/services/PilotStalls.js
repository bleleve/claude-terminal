/**
 * A topic that stalled: its pilot waits on a session it gave work to, and
 * that session stopped without a word to it.
 *
 * Seen in a real topic (2026-12-12): the pilot briefed a session ("open the
 * pull request, get CI green, do not merge"), ended its turn on "I will check
 * its pull request when it reports", and rested. The session got CI green,
 * found no `pilot_report` that fit ("done" meant merged), ended its turn on a
 * summary the pilot never reads, and rested too. Nothing ran and nothing
 * waited on the user for eight hours, until the user asked the pilot where
 * it was. `pilot_report` has a `ready` case for that now, and this is the
 * net under it: the Navigator (AutopilotCrew) reads a stall from the tabs and
 * tells the pilot, on Confirm in ASK, by itself in AUTO. A rule, no model.
 *
 * A session owes its pilot a word from the moment its pilot gives it work (a
 * brief, a tab_send framed as the pilot's; a ticket session the pilot's topic
 * launched) until it reports done, ready or a question. A message the user
 * types into it makes it the user's: it owes the pilot nothing then. Nor
 * once its pilot stops piloting, or it moves to another topic.
 *
 * Main keeps a mark of its own (main/services/PilotGuard.js `owing`), set
 * when the turn that reads the pilot's message starts rather than when it is
 * queued, and only asks about a tab it marked. What main cannot see in the
 * messages (a ticket handed out, a restored tab, the user taking the session
 * over, the pilot stopping, the tab changing topic) is told to it from here
 * (`tellMain`).
 *
 * A topic is stalled on a session when all of this holds, for STALL_MS:
 *
 *   - the session owes its pilot a word, and a turn of its ended since;
 *   - it rests with nothing to wake it: no prompt open, no background task,
 *     no dated wait, no scheduled job, no hold, no session it handed work to
 *     still at work;
 *   - no agent saw it come to rest since (a pilot's tab_wait on it returns
 *     then, and the pilot knows);
 *   - the pilot rests: no turn under way, no prompt open, no hold, no dated
 *     wait. A background task or a scheduled job of the pilot's does not
 *     stop the rule: then the session must have stayed still for
 *     STALL_WATCHED_MS instead.
 *
 * Why a pilot's watcher does not count as the way back (2026-12-13): a pilot
 * that chains background watchers (a pull request's checks, one session going
 * quiet) is never without one, and the rule never ran for its topic. A review
 * session it briefed ended its turn and sat there for half an hour, its
 * report in a file, until the user asked the pilot what came next. A watcher
 * watches what its pilot thought of when it started it, not every session
 * the pilot waits on; the longer delay leaves it the time to wake the pilot
 * first when it does cover that session.
 *
 * Each stall is told once: its state is the sessions and the moment each
 * came to rest. Telling the pilot also counts as the session's word, so a
 * pilot that decides to wait is not told again until the session moves.
 */

'use strict';

const { formatReport, parseRelayed } = require('../ui/components/chat/relayedReports');

/** How long a topic must stay still before it counts as stalled. */
const STALL_MS = 2 * 60 * 1000;
/**
 * How long a session must stay still when its pilot holds a background task
 * or a scheduled job, which may be watching that very session.
 */
const STALL_WATCHED_MS = 10 * 60 * 1000;
/** How much of a session's last message reaches the pilot, and the card. */
const EXCERPT_MAX = 800;
const LINE_MAX = 160;

const terminals = () => require('../state/terminals.state');
const api = () => window.electron_api;

function save() {
  try { require('./TerminalSessionService').saveTerminalSessions(); } catch (e) { /* saved with the next change */ }
}

// ── What the tabs carry ──────────────────────────────────────────────────────
//
//   owesPilotSince  when its pilot last gave it work it has not reported on
//   restedAt        when its last turn ended
//   agentSawAt      when an agent's tab_wait last saw it come to rest

/**
 * Tell main what a tab owes where only the renderer decides it
 * (main/services/PilotGuard.js setOwes). Main marks a pilot's message on its
 * own, when the turn that reads it starts: marking it here as it is queued
 * would make the turn running owe a word on a message it has not read.
 */
function tellMain(id, owes) {
  const tabId = terminals().getTerminal(id)?.tabId;
  if (!tabId) return;
  try {
    Promise.resolve(api()?.chat?.pilotOwes?.({ tabId, owes })).catch(() => {});
  } catch (e) { /* no bridge: main asks nothing of this tab */ }
}

/** The pilot gave the session work: it owes the pilot a word from now. */
function mark(id, at = Date.now()) {
  if (id == null || !terminals().getTerminal(id)) return false;
  terminals().updateTerminal(id, { owesPilotSince: at });
  save();
  return true;
}

/**
 * A ticket handed out in the pilot's topic, its brief sent (TicketSessions):
 * the brief is not framed as the pilot's, so main hears it from here.
 */
function owe(id, at = Date.now()) {
  if (mark(id, at)) tellMain(id, true);
}

/**
 * The session reported to its pilot, the pilot was told for it, the user
 * took it over, its pilot stopped or it moved to another topic: it owes
 * nothing, here and in main.
 */
function answered(id) {
  if (id == null || !terminals().getTerminal(id)?.owesPilotSince) return;
  terminals().updateTerminal(id, { owesPilotSince: null });
  save();
  tellMain(id, false);
}

/**
 * The topic's pilot stopped piloting: its sessions owe it nothing any more,
 * and a later pilot of the topic did not give them that work.
 */
function settleTopic(topicId) {
  if (!topicId) return;
  for (const [id, td] of terminals().getTerminals()) {
    if (td?.topic?.id === topicId) answered(id);
  }
}

/**
 * A message reaching a chat session (ChatView's send). One its pilot framed
 * is work it owes the pilot a word on; one the user typed in its composer
 * makes the session theirs. Anything else sent from outside (the Mechanic's
 * fix, another session's message) leaves it as it was.
 * @param {{ fromOutside: boolean }} how whether it came from outside the composer
 */
function noteMessage(id, text, { fromOutside = false } = {}) {
  if (id == null) return;
  const relayed = parseRelayed(text);
  if (fromOutside) {
    // Main marks it itself, when the turn that reads it starts.
    if (relayed?.some((r) => r.kind === 'message' && r.sender === 'pilot')) mark(id);
    return;
  }
  if (!relayed) answered(id);
}

/** An agent's tab_wait saw the tab come to rest. */
function sawRest(tabId, status) {
  if (status !== 'idle') return;
  const found = terminals().getTerminalByTabId(tabId);
  if (found) terminals().updateTerminal(found.id, { agentSawAt: Date.now() });
}

/** What a saved tab keeps of it: only for a session that owes its pilot a word. */
function saved(td) {
  if (!td?.owesPilotSince) return null;
  return { since: td.owesPilotSince, restedAt: td.restedAt || null, sawAt: td.agentSawAt || null };
}

/**
 * Put it back on a restored tab, and in main, which starts with no mark: a
 * restored session that owed its pilot a word still owes it on the turn it
 * ends next.
 */
function restore(id, raw) {
  if (id == null || !raw || !Number.isFinite(raw.since)) return;
  terminals().updateTerminal(id, {
    owesPilotSince: raw.since,
    ...(Number.isFinite(raw.restedAt) ? { restedAt: raw.restedAt } : {}),
    ...(Number.isFinite(raw.sawAt) ? { agentSawAt: raw.sawAt } : {}),
  });
  tellMain(id, true);
}

// ── The rule ─────────────────────────────────────────────────────────────────

/** A session still at work: a turn running or starting, a prompt open, a background task. */
const atWork = (td) => td?.status === 'working' || td?.status === 'loading' || !!td?.pendingPermission || td?.backgroundTasks > 0;

/**
 * Whether a session the tab opened (`terminal_create`, `openedBy`) or last
 * wrote to (`tab_send`, `briefedBy`), both recorded by features/mcpTabCreate.js
 * and mcpTabSend.js, is still at work: what it sends back when it is done
 * wakes the tab. A session that split its work over sessions of its own and
 * waits on them was sent back to report at every turn end.
 */
function helperAtWork(td) {
  if (!td?.tabId) return false;
  for (const other of terminals().getTerminals().values()) {
    if (other !== td && (other?.openedBy === td.tabId || other?.briefedBy === td.tabId) && atWork(other)) return true;
  }
  return false;
}

/**
 * Whether a chat session rests with nothing that will wake it, and has for
 * STALL_MS. A session restored without a turn since has no `restedAt`: it
 * rests from before, which is long enough.
 */
function stillFor(td, now) {
  return td?.mode === 'chat'
    && td.status === 'ready'
    && !td.pendingPermission
    && !(td.backgroundTasks > 0)
    && !td.wait
    && !(Array.isArray(td.crons) && td.crons.length)
    && !td.onHold
    && !helperAtWork(td)
    && (!td.restedAt || now - td.restedAt >= STALL_MS);
}

/** Whether a session has a way back of its own: a background task or a scheduled job. */
const watching = (td) => td?.backgroundTasks > 0 || (Array.isArray(td?.crons) && td.crons.length > 0);

/**
 * Whether a pilot rests, as the rule asks of it: no turn under way, no
 * prompt open, no hold, no dated wait, for STALL_MS. Unlike a session, its
 * background tasks and scheduled jobs do not count: a pilot that always holds
 * a watcher would otherwise never be told (see the header).
 */
function pilotRests(td, now) {
  return td?.mode === 'chat'
    && td.status === 'ready'
    && !td.pendingPermission
    && !td.wait
    && !td.onHold
    && (!td.restedAt || now - td.restedAt >= STALL_MS);
}

/**
 * The sessions of a topic stalled on its pilot, or none.
 * @param {Array<[any, Object]>} tabs the topic's Claude sessions, as [terminal id, termData]
 * @param {[any, Object]|null} pilot
 * @returns {Array<[any, Object]>}
 */
function stalledIn(tabs, pilot, now = Date.now()) {
  if (!pilot || !pilotRests(pilot[1], now)) return [];
  // The pilot's watcher may cover a session: leave it the time to wake the pilot first.
  const still = watching(pilot[1]) ? STALL_WATCHED_MS : STALL_MS;
  return tabs.filter(([, td]) => td !== pilot[1]
    && !!td.owesPilotSince
    && Number.isFinite(td.restedAt) && td.restedAt > td.owesPilotSince
    && !(td.agentSawAt >= td.restedAt)
    && stillFor(td, now)
    && now - td.restedAt >= still);
}

/** The state a stall is told once for: each session and when it came to rest. */
function stateOf(stalled) {
  return stalled.map(([id, td]) => `${td.claudeSessionId || `tab:${id}`}@${td.restedAt}`).sort().join('|');
}

const cut = (s, n) => {
  const text = String(s || '').trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

/** The first line of an excerpt, for a card's one line. */
const firstLine = (text) => cut(String(text || '').split('\n').map((l) => l.trim()).find(Boolean) || '', LINE_MAX);

/**
 * A session's last words: the end of its last message, read from its
 * transcript (the tab holds no copy of it). '' when it cannot be read.
 */
async function lastWords(td, max = EXCERPT_MAX) {
  const projectPath = td?.project?.path;
  const sessionId = td?.claudeSessionId;
  if (!projectPath || !sessionId) return '';
  try {
    const res = await api()?.chat?.loadHistory?.({ projectPath, sessionId, limit: 40 });
    const msgs = res?.success && Array.isArray(res.messages) ? res.messages : [];
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (m?.role === 'assistant' && m.type === 'text' && String(m.text || '').trim()) return cut(m.text, max);
    }
  } catch (e) { /* the pilot is told all the same */ }
  return '';
}

/** "12 min", "3 h 05": how long ago, as the pilot reads it. */
function ago(at, now) {
  const min = Math.max(1, Math.round((now - at) / 60000));
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

/**
 * What the pilot is told, in English like every prompt the app writes, and
 * short (chat/relayedReports.js): who stopped, its last words, and one line
 * on what to do. The chat folds it like a report.
 * @param {Array<{ name: string, tab?: string, restedAt: number, excerpt?: string }>} sessions
 */
function messageFor(sessions, now = Date.now()) {
  return sessions.map((s) => formatReport({
    kind: 'stalled',
    from: s.name || s.tab || '',
    tab: s.tab || '',
    lines: [
      `It ended its turn ${ago(s.restedAt, now)} ago without reporting to you, and nothing runs in it now.${s.excerpt ? ' Its last message:' : ''}`,
      // A blank line after the quote, or markdown carries the next line into it.
      s.excerpt ? `${s.excerpt.split('\n').map((l) => `> ${l}`).join('\n')}\n` : '',
      'Take the next step: send it what to do with tab_send, or tell the user what waits on them.',
    ],
  })).join('\n\n');
}

module.exports = {
  STALL_MS,
  STALL_WATCHED_MS,
  mark,
  owe,
  answered,
  settleTopic,
  helperAtWork,
  noteMessage,
  sawRest,
  saved,
  restore,
  stillFor,
  pilotRests,
  stalledIn,
  stateOf,
  lastWords,
  firstLine,
  messageFor,
};
