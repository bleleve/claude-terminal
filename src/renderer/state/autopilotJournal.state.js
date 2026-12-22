/**
 * The renderer's copy of the Autopilot's decision journal
 * (shared/autopilot-journal.js, written by main's services/AutopilotJournal.js):
 * every event kept, read once, then followed event by event.
 *
 * It also names the tabs the journal speaks of. Only the renderer knows a
 * tab's name and topic, and a tab closes: each time an event arrives about an
 * open tab, or a tab the journal knows is renamed or moved to another topic,
 * its label goes to main, which keeps it so the session stays named and
 * grouped once closed.
 */

'use strict';

const { State } = require('./State');
const J = require('../../shared/autopilot-journal');

const autopilotJournalState = new State({ events: [], labels: {}, loaded: false });

let _wired = false;
let _unsubscribeTabs = null;
/** Memoised dossiers for the events and labels they were built from. */
let _memo = { events: null, labels: null, decisions: [] };
/** Memoised tab ids the events speak of: tabs change far more often than the journal. */
let _known = { events: null, tabs: new Set() };

const api = () => window.electron_api?.autopilot;

/** The label a tab would get now, or null for a tab not open. */
function labelOfTab(td) {
  if (!td?.tabId) return null;
  const topic = td.topic && typeof td.topic === 'object' ? td.topic : null;
  return {
    tabId: String(td.tabId),
    name: td.name || null,
    topicId: topic?.id || null,
    topicName: topic?.name || null,
    projectId: td.parentProjectId || td.project?.id || null,
    // What reopening it takes once closed (services/AutopilotRedirect.js).
    cliSessionId: td.claudeSessionId || null,
    cwd: td.cwd || null,
    mode: td.mode || null,
    topicRole: td.topicRole || null,
  };
}

/** Send main the label of every open tab the journal speaks of that says something new. */
function syncLabels() {
  const { events, labels } = autopilotJournalState.get();
  if (!events.length) return;
  let terminals;
  try { terminals = require('./terminals.state').terminalsState.get().terminals; } catch (e) { return; }
  if (!terminals?.size) return;
  if (_known.events !== events) _known = { events, tabs: new Set(events.map((e) => e.tabId).filter(Boolean)) };
  const known = _known.tabs;
  for (const td of terminals.values()) {
    if (!td?.tabId || !known.has(String(td.tabId))) continue;
    const next = labelOfTab(td);
    if (next && J.labelChanged(labels[next.tabId], next)) {
      // Main writes it and sends it back (onJournalLabel): no second write meanwhile.
      autopilotJournalState.set({ labels: { ...labels, [next.tabId]: { type: 'label', at: Date.now(), ...next } } });
      api()?.journalLabel?.(next);
    }
  }
}

function addEvent(e) {
  if (!e || !Number.isFinite(e.at)) return;
  const { events } = autopilotJournalState.get();
  autopilotJournalState.set({ events: [...events, e] });
  if (e.tabId) syncLabels();
}

function addLabel(label) {
  if (!label?.tabId) return;
  autopilotJournalState.set({ labels: { ...autopilotJournalState.get().labels, [label.tabId]: label } });
}

/** Load once and follow main. Resolves even without the bridge (tests, old builds). */
async function initAutopilotJournal() {
  if (_wired) return;
  _wired = true;
  const bridge = api();
  if (!bridge?.journal) return;
  // Events that arrive during the first read are kept, then merged with it.
  const early = [];
  let loaded = false;
  bridge.onJournalEvent?.((e) => (loaded ? addEvent(e) : early.push(e)));
  bridge.onJournalLabel?.(addLabel);
  try {
    const res = await bridge.journal();
    if (res?.success !== false) {
      const seen = new Set((res.events || []).map((e) => `${e.at}|${e.decisionId}|${e.event}`));
      const events = [...(res.events || []), ...early.filter((e) => !seen.has(`${e.at}|${e.decisionId}|${e.event}`))];
      autopilotJournalState.set({ events, labels: { ...(res.labels || {}), ...autopilotJournalState.get().labels }, loaded: true });
    }
  } catch (e) {
    console.error('[Autopilot] journal unavailable:', e.message);
  }
  loaded = true;
  syncLabels();
  try {
    _unsubscribeTabs = require('./terminals.state').terminalsState.subscribe(syncLabels);
  } catch (e) { /* no tabs to name */ }
}

/** The journal as dossiers, newest first (shared/autopilot-journal.js decisionsOf). */
function decisions() {
  const { events, labels } = autopilotJournalState.get();
  if (_memo.events !== events || _memo.labels !== labels) {
    _memo = { events, labels, decisions: J.decisionsOf(events, labels) };
  }
  return _memo.decisions;
}

/**
 * Every tab id a conversation has had. A tab gets a new id at each restart
 * of the app; its label keeps the CLI session id, which does not change, so
 * the decisions made about it before a restart are still its own.
 * @param {string|null} tabId the tab's id now
 * @param {string|string[]|null} cliSessionId its conversation's; several when
 *   it was carried over from one session to the next on a summary
 * @returns {string[]}
 */
function tabIdsOfSession(tabId, cliSessionId) {
  const ids = new Set(tabId ? [String(tabId)] : []);
  const sessions = [cliSessionId].flat().filter(Boolean);
  if (sessions.length) {
    for (const label of Object.values(autopilotJournalState.get().labels || {})) {
      if (sessions.includes(label?.cliSessionId)) ids.add(label.tabId);
    }
  }
  return [...ids];
}

/**
 * The open tab a journal tab id stands for: the same tab, or after a restart
 * the one now holding its conversation. Null when it is closed.
 * @returns {{ id: any, data: Object }|null}
 */
function openTabOf(tabId) {
  if (!tabId) return null;
  let terminals;
  try { terminals = require('./terminals.state').terminalsState.get().terminals; } catch (e) { return null; }
  const cli = autopilotJournalState.get().labels?.[tabId]?.cliSessionId || null;
  for (const [id, data] of terminals || []) {
    if (data?.tabId != null && String(data.tabId) === String(tabId)) return { id, data };
  }
  if (!cli) return null;
  for (const [id, data] of terminals || []) {
    if (data?.claudeSessionId === cli) return { id, data };
  }
  return null;
}

/** A tab's events, newest first. */
function eventsForTab(tabId, limit = 30) {
  if (!tabId) return [];
  const out = [];
  const { events } = autopilotJournalState.get();
  for (let i = events.length - 1; i >= 0 && out.length < limit; i--) {
    if (events[i].tabId === tabId) out.push(events[i]);
  }
  return out;
}

/** The newest events of every tab, newest first. */
function latestEvents(limit = 30) {
  return autopilotJournalState.get().events.slice(-limit).reverse();
}

function _reset() {
  _wired = false;
  _unsubscribeTabs?.();
  _unsubscribeTabs = null;
  _memo = { events: null, labels: null, decisions: [] };
  _known = { events: null, tabs: new Set() };
  autopilotJournalState.set({ events: [], labels: {}, loaded: false });
}

module.exports = { autopilotJournalState, initAutopilotJournal, decisions, eventsForTab, latestEvents, labelOfTab, syncLabels, tabIdsOfSession, openTabOf, _reset };
