/**
 * Tab topics
 *
 * A topic groups the Claude sessions that work on one thing: a ticket, a
 * feature, an incident. It is stored on the tabs themselves
 * (`termData.topic = { id, name }`), saved with them in
 * terminal-sessions.json, and nowhere else. The list of topics is whatever the
 * open tabs carry.
 *
 * That is the whole lifecycle. A topic ends when its last tab closes, so there
 * is no delete to write, no orphan a crash can leave behind and nothing to
 * clean up at startup. Quitting the app does not close sessions: tabs restored
 * on the next launch come back with their topic.
 *
 * Creating a topic always puts a tab in it (a new session, or the tab it was
 * made from). An empty topic would already be one whose sessions are all
 * closed.
 *
 * The tab bar draws a topic as a chip in its colour (TerminalManager); the
 * sessions of the open topic, the active tab's, sit on a row under the bar,
 * the pilot first. A tab dropped on a chip joins its topic. The name and the
 * colour are saved with the tabs and survive a restart.
 *
 * A topic may have a pilot (`termData.topicRole = 'pilot'`, one per topic): a
 * chat session that plans the topic, opens sessions for its parts and hears
 * back from them (services/PilotReports.js). It leads its topic's row and
 * stays open while the sessions it runs are (pilotChildren). Only when the
 * user makes one: a topic is a group of tabs first, and most have no pilot.
 *
 * Pure: no DOM, no state module, so the rules are testable on their own.
 */

'use strict';

const NAME_MAX = 80;
// Chrome's tab-group palette, as keys: base.css maps each to --topic-<key>.
// A topic keeps the colour it was given, so it does not change when another
// topic opens or closes, nor across a restart.
const COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'];

/**
 * A topic as stored, or null when it is not one. Names are trimmed and capped
 * so a pasted paragraph cannot become a tab label. A colour outside the
 * palette is dropped, not refused: the tab gets a new one. The `collapsed`
 * flag of the folding era is dropped too: the open topic is the active tab's.
 * @param {*} raw
 * @returns {{ id: string, name: string, color?: string }|null}
 */
function normalizeTopic(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  const name = typeof raw.name === 'string' ? raw.name.trim().replace(/\s+/g, ' ').slice(0, NAME_MAX) : '';
  if (!id || !name) return null;
  return COLORS.includes(raw.color) ? { id, name, color: raw.color } : { id, name };
}

/**
 * The colour for a topic joining the bar: the first one no open topic uses,
 * in palette order, like Chrome. Once all are taken, they repeat.
 * @param {Array<{ color?: string }>} openTopics
 */
function pickColor(openTopics) {
  const used = new Set(openTopics.map(tp => tp.color).filter(Boolean));
  return COLORS.find(c => !used.has(c)) || COLORS[openTopics.length % COLORS.length];
}

/**
 * A fresh topic named by the user, or null for a blank name. Without a colour
 * (or with one outside the palette) the tab it goes on picks one.
 */
function newTopic(name, color) {
  const id = `topic-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return normalizeTopic({ id, name, color });
}

/**
 * The topic of a session started from a ticket. Its id is the ticket's, so a
 * second session started from the same ticket joins the first one's topic.
 * @param {string} connectionId
 * @param {{ key?: string, title?: string }} issue
 */
function ticketTopic(connectionId, issue) {
  if (!issue || typeof issue.key !== 'string' || !issue.key) return null;
  const name = issue.title ? `${issue.key} ${issue.title}` : issue.key;
  return normalizeTopic({ id: `ticket:${connectionId || ''}:${issue.key}`, name });
}

/**
 * Whether a tab can be in a topic: a Claude session, chat or CLI, or a plain
 * terminal (a dev server, a watcher the topic's work needs). Type consoles
 * (FiveM, webapp…) and file viewers are not restored at startup, so either
 * would be a member that silently disappears.
 */
function canHoldTopic(termData) {
  if (!termData) return false;
  return !termData.type || termData.type === 'terminal';
}

/**
 * A Claude session, chat or CLI, as opposed to a plain shell: what the board,
 * a chip's state and the Autopilot's crew read. Only one in the chat pilots
 * a topic (canPilot).
 */
function isClaudeSession(termData) {
  return canHoldTopic(termData) && !termData.isBasic;
}

/**
 * Whether a tab can pilot its topic: a Claude session in the chat. The
 * sessions it runs report to it as cards in its chat (chat/pilotReports.js)
 * and its guards ride on the chat's SDK session (main/services/PilotGuard.js),
 * so a CLI session in the terminal would be a pilot nothing reaches. For the
 * same reason a pilot never switches to the terminal (TerminalManager).
 */
function canPilot(termData) {
  return isClaudeSession(termData) && termData.mode === 'chat';
}

/**
 * The sessions a pilot still runs: the other Claude sessions of its topic.
 * While one is open the pilot stays open, since closing it would leave them
 * reporting to no one. A plain terminal in the topic (a dev server) is the
 * topic's tool, not a session the pilot hands work to, and does not count,
 * as the Autopilot's crew reads it too. Empty for a tab that is not a pilot.
 * @param {Map<string|number, Object>} terminals
 * @param {string|number} id
 * @returns {Array<string|number>}
 */
function pilotChildren(terminals, id) {
  if (!terminals) return [];
  const pilot = [...terminals.entries()].find(([tabId]) => String(tabId) === String(id))?.[1];
  const topic = pilot?.topicRole === 'pilot' ? normalizeTopic(pilot.topic) : null;
  if (!topic) return [];
  const children = [];
  for (const [tabId, td] of terminals) {
    if (String(tabId) !== String(id) && normalizeTopic(td?.topic)?.id === topic.id && isClaudeSession(td)) children.push(tabId);
  }
  return children;
}

/**
 * Whether a topic has a pilot among the open tabs. Leading is part of
 * piloting: in a topic without one (the usual case, since a pilot is the
 * user's choice), no session leads another, whatever a tab recorded when
 * it was opened.
 * @param {Map<string|number, Object>} terminals
 * @param {string|null|undefined} topicId
 * @returns {boolean}
 */
function hasPilot(terminals, topicId) {
  if (!terminals || !topicId) return false;
  for (const td of terminals.values()) {
    if (td?.topicRole === 'pilot' && normalizeTopic(td.topic)?.id === topicId) return true;
  }
  return false;
}

/**
 * A session's lead, as a tab stores it (`termData.ledBy`): the session of its
 * topic that opened it and gave it its brief, when that session is not the
 * topic's pilot. The lead is its sub-pilot: the child tells it when its work
 * lands or waits on it (done, ready: reportsToLead), owes it a word, and the
 * Autopilot's crew shows it what concerns the child (services/PilotReports.js,
 * services/PilotStalls.js, services/AutopilotCrew.js). Its questions and the
 * work it finds still go to the topic's pilot, which holds the plan and where
 * the user decides.
 *
 * Both of the lead's ids are kept: its tab id names it while the app runs,
 * and its conversation's id names it after a restart, when every tab is
 * given a new tab id. The name is only for what a reader is told.
 * `yielded`: the topic's pilot wrote to the session after its lead did, so
 * the end of its work goes to the topic's pilot until its lead writes again
 * (ledByAfterMessage).
 * @param {*} raw
 * @returns {{ tabId: string|null, sessionId: string|null, name: string, yielded?: true }|null}
 */
function normalizeLedBy(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const tabId = typeof raw.tabId === 'string' && raw.tabId ? raw.tabId : null;
  const sessionId = typeof raw.sessionId === 'string' && raw.sessionId ? raw.sessionId : null;
  if (!tabId && !sessionId) return null;
  return {
    tabId,
    sessionId,
    name: typeof raw.name === 'string' ? raw.name.slice(0, NAME_MAX) : '',
    ...(raw.yielded === true ? { yielded: true } : {}),
  };
}

/** What a child keeps of the session that leads it. */
function ledByOf(leadTd) {
  return normalizeLedBy({ tabId: leadTd?.tabId, sessionId: leadTd?.claudeSessionId, name: leadTd?.name || '' });
}

/**
 * Whether `leadTd` leads `childTd`: it is the session the child's `ledBy`
 * names, a Claude session in the chat (canPilot), and in the child's topic
 * still. A lead that left the topic, or closed, leads nothing: its children
 * fall back on the topic's pilot.
 */
function leads(leadTd, childTd) {
  const by = normalizeLedBy(childTd?.ledBy);
  if (!by || !leadTd || leadTd === childTd || !canPilot(leadTd)) return false;
  const topic = normalizeTopic(childTd.topic);
  if (!topic || normalizeTopic(leadTd.topic)?.id !== topic.id) return false;
  return (!!by.tabId && leadTd.tabId === by.tabId) || (!!by.sessionId && leadTd.claudeSessionId === by.sessionId);
}

/**
 * The tab that leads a session, or null: none recorded, its lead closed or
 * left the topic, or the topic has no pilot (hasPilot). The topic's pilot
 * leads everything else in its topic, which callers read from the pilot
 * itself.
 * @param {Map<string|number, Object>} terminals
 * @param {string|number} id
 * @returns {string|number|null}
 */
function leadOf(terminals, id) {
  if (!terminals) return null;
  const td = [...terminals.entries()].find(([tabId]) => String(tabId) === String(id))?.[1];
  if (!td?.ledBy || td.topicRole === 'pilot') return null;
  if (!hasPilot(terminals, normalizeTopic(td.topic)?.id)) return null;
  for (const [tabId, other] of terminals) {
    if (leads(other, td)) return tabId;
  }
  return null;
}

/**
 * The tab that hears when a session's work lands or waits on it (a done or
 * ready report, services/PilotReports.js) instead of the topic's pilot, or
 * null: the session's lead (leadOf), unless the topic's pilot gave it work
 * since its lead last wrote to it (`yielded`). The lead briefed that work and
 * waits on it; work the topic's pilot handed out is the pilot's to hear of.
 * @param {Map<string|number, Object>} terminals
 * @param {string|number} id
 * @returns {string|number|null}
 */
function reportsToLead(terminals, id) {
  const leadId = leadOf(terminals, id);
  if (leadId == null) return null;
  const td = [...terminals.entries()].find(([tabId]) => String(tabId) === String(id))?.[1];
  return normalizeLedBy(td?.ledBy)?.yielded ? null : leadId;
}

/**
 * What a session's `ledBy` becomes once `fromTd` wrote to it, or undefined
 * when it stays as it is. The topic's pilot writing to it hands the end of
 * its work to the topic's pilot (`yielded`): it gave the session work its lead
 * never heard of. Its lead writing again takes it back. The topic's pilot
 * answering a question the session sent it up (the session on hold for it,
 * terminal/sessionHold.js) gives it no new work, so it changes nothing: read
 * the hold before the message lifts it.
 * @param {Object|null|undefined} fromTd the sending tab
 * @param {Object|null|undefined} toTd the receiving tab, as it is before the message
 * @returns {{ tabId: string|null, sessionId: string|null, name: string, yielded?: true }|undefined}
 */
function ledByAfterMessage(fromTd, toTd) {
  const by = normalizeLedBy(toTd?.ledBy);
  if (!by || !fromTd || fromTd === toTd) return undefined;
  const topicId = normalizeTopic(toTd.topic)?.id;
  if (!topicId || normalizeTopic(fromTd.topic)?.id !== topicId) return undefined;
  if (fromTd.topicRole === 'pilot') {
    if (by.yielded || toTd.onHold?.kind === 'question') return undefined;
    return { ...by, yielded: true };
  }
  if (!by.yielded || !leads(fromTd, toTd)) return undefined;
  const { yielded, ...back } = by;
  return back;
}

/**
 * The sessions a tab leads and that are still open in its topic.
 * @param {Map<string|number, Object>} terminals
 * @param {string|number} id
 * @returns {Array<string|number>}
 */
function ledChildren(terminals, id) {
  if (!terminals) return [];
  const lead = [...terminals.entries()].find(([tabId]) => String(tabId) === String(id))?.[1];
  if (!lead || !hasPilot(terminals, normalizeTopic(lead.topic)?.id)) return [];
  const children = [];
  for (const [tabId, td] of terminals) {
    if (String(tabId) !== String(id) && td?.topicRole !== 'pilot' && isClaudeSession(td) && leads(lead, td)) children.push(tabId);
  }
  return children;
}

/**
 * The topics the tabs carry, in the order their first tab was opened. Tabs
 * that disagree on a topic's name (a rename half applied) take the first one.
 * @param {Map<string|number, Object>} terminals
 * @returns {Array<{ id: string, name: string, tabIds: Array<string|number> }>}
 */
function listTopics(terminals) {
  const byId = new Map();
  if (!terminals) return [];
  for (const [tabId, td] of terminals) {
    const topic = normalizeTopic(td?.topic);
    if (!topic) continue;
    let entry = byId.get(topic.id);
    if (!entry) {
      entry = { ...topic, tabIds: [] };
      byId.set(topic.id, entry);
    }
    entry.tabIds.push(tabId);
  }
  return [...byId.values()];
}

/**
 * The topic of a session another session opens (the MCP `terminal_create`
 * tool). By default the caller's own, so what a session spawns lands in its
 * group; `none` for no topic; any other text names one, the open topic of
 * that name (case aside) or a new one. The caller is known only for a chat
 * session, whose call the app stamps on its way (main/services/PilotGuard.js).
 * @param {{ topic?: string, callerTabId?: string }} request
 * @param {Map<string|number, Object>} terminals
 * @returns {{ id: string, name: string, color?: string }|null}
 */
function topicForSpawn(request, terminals) {
  const want = typeof request?.topic === 'string' ? request.topic.trim() : '';
  const key = want.toLowerCase();
  if (key === 'none') return null;
  if (!want || key === 'inherit') {
    const caller = request?.callerTabId;
    if (!caller || !terminals) return null;
    for (const td of terminals.values()) {
      if (td?.tabId !== caller) continue;
      const topic = normalizeTopic(td.topic);
      return topic ? normalizeTopic({ id: topic.id, name: topic.name, color: topic.color }) : null;
    }
    return null;
  }
  const open = listTopics(terminals).find(tp => tp.name.toLowerCase() === key);
  return open ? normalizeTopic({ id: open.id, name: open.name, color: open.color }) : newTopic(want);
}

/**
 * The topic a tab has once dropped between two others, the way Chrome's tab
 * groups behave: dropped inside another group it joins it, dragged away from
 * its own it leaves it, and a group of one moves as a whole rather than
 * dissolving (leaving would end the topic).
 * @param {Object|null} own the dragged tab's topic
 * @param {Object|null} prev topic of the visible tab now before it
 * @param {Object|null} next topic of the visible tab now after it
 * @param {number} ownGroupSize tabs in the dragged tab's topic, itself included
 * @returns {Object|null}
 */
function topicAfterDrop(own, prev, next, ownGroupSize) {
  const o = own?.id, p = prev?.id, n = next?.id;
  if (o && (p === o || n === o)) return own;
  if (p && p === n) return prev;
  if (o && ownGroupSize > 1) return null;
  return own || null;
}

/**
 * The topic entries of a tab's context menu: join or move to another topic,
 * start a new one from this tab, leave the current one.
 *
 * The other topics sit in one submenu, however many there are: each with its
 * colour and its number of sessions, the topics of this tab's project first
 * under their own heading, and a filter field once the list is long
 * (ContextMenu). Inline, past a handful, the menu stopped being a menu. Each
 * row also carries `paletteLabel`, the one-line wording Ctrl+P lists it by.
 *
 * @param {Object} termData the tab
 * @param {Array<{ id: string, name: string, color?: string, tabIds?: Array }>} topics every open topic
 * @param {Object} deps
 * @param {(key: string, params?: Object) => string} deps.t
 * @param {(topic: Object) => void} deps.onMove
 * @param {() => void} deps.onNew
 * @param {() => void} deps.onRemove
 * @param {() => void} [deps.onPilot] makes the tab its topic's pilot; no entry without it
 * @param {() => void} [deps.onStopPilot] the pilot stops piloting; no entry without it
 * @param {(topic: Object) => boolean} [deps.inProject] whether a topic has a tab in this tab's project
 * @returns {Array<Object>} ContextMenu items, empty for a tab that cannot hold one
 */
function topicMenuItems(termData, topics, { t, onMove, onNew, onRemove, onPilot = null, onStopPilot = null, inProject = () => true }) {
  if (!canHoldTopic(termData)) return [];
  const current = normalizeTopic(termData.topic);
  const others = topics.filter(tp => !current || tp.id !== current.id);
  const icon = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const items = [];
  if (others.length) {
    const row = (tp) => ({
      label: tp.name,
      paletteLabel: t(current ? 'tabs.topicMoveTo' : 'tabs.topicAddTo', { name: tp.name }),
      // The colour key is the palette's (normalizeTopic drops any other), never the user's text.
      icon: `<span class="context-menu-topic-dot" data-topic-color="${COLORS.includes(tp.color) ? tp.color : ''}"></span>`,
      count: Array.isArray(tp.tabIds) ? tp.tabIds.length : null,
      onClick: () => onMove(normalizeTopic(tp)),
    });
    const here = others.filter(tp => inProject(tp));
    const elsewhere = others.filter(tp => !inProject(tp));
    const submenu = here.length && elsewhere.length
      ? [{ header: t('tabs.topicsHere') }, ...here.map(row), { header: t('tabs.topicsElsewhere') }, ...elsewhere.map(row)]
      : others.map(row);
    items.push({ label: t(current ? 'tabs.topicMoveToMenu' : 'tabs.topicAddToMenu'), icon, submenu, filterPlaceholder: t('tabs.topicFilter') });
  }
  items.push({ label: t('tabs.topicNew'), icon, onClick: onNew });
  if (current) {
    // The session that runs the topic: the one that plans it.
    // The pilot is opt-in both ways: made from here or from the new topic
    // dialog, and given back from here.
    if (termData.topicRole === 'pilot') {
      if (onStopPilot) items.push({ label: t('tabs.topicStopPilot'), icon: PILOT_ICON, onClick: onStopPilot });
    } else if (onPilot && canPilot(termData)) {
      items.push({ label: t('tabs.topicMakePilot'), icon: PILOT_ICON, onClick: onPilot });
    }
    items.push({ label: t('tabs.topicRemove', { name: current.name }), icon, onClick: onRemove });
  }
  return items;
}

/**
 * The tab to show when the one on screen closes, inside its group (its topic,
 * or the sessions outside any), so closing a session never lands the user in
 * another topic: the one of the group last used, else its pilot, else the tab
 * beside it, the next one first, as Chrome does inside a tab group. Null when
 * nothing of the group is left; the caller then falls back to the project's
 * last used tab.
 * @param {Object} p
 * @param {Array} p.candidates the group's tabs still open and shown, the closed one excluded
 * @param {Array} [p.history] tab ids by activation, oldest first
 * @param {*} [p.pilot] the group's pilot
 * @param {*} [p.after] the group's tab right after the closed one in the bar
 * @param {*} [p.before] the group's tab right before it
 * @returns {*} a tab id from candidates, or null
 */
function successorInGroup({ candidates, history = [], pilot = null, after = null, before = null }) {
  const find = (id) => (id == null ? undefined : candidates.find(c => String(c) === String(id)));
  for (let i = history.length - 1; i >= 0; i--) {
    const hit = find(history[i]);
    if (hit !== undefined) return hit;
  }
  for (const id of [pilot, after, before]) {
    const hit = find(id);
    if (hit !== undefined) return hit;
  }
  return candidates.length ? candidates[0] : null;
}

/**
 * The pilot's mark: a pilot's wings with a star, the badge an aviator wears,
 * read as "pilot" where a compass was not. One session per topic may be its pilot,
 * the one that plans it and hands each ticket to a session of its own
 * (services/TicketSessions.js); it leads its group in the tab bar.
 */
const PILOT_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M10 9C6.5 8.6 3.6 6.6 1.2 3.2C1.4 6.8 2.8 9.4 4.6 10.6C3.4 10.7 2.4 10.5 1.6 10.1C2.6 12.7 4.6 14.1 6.8 14.3C6 14.9 5.2 15.2 4.4 15.3C6.4 16.9 8.4 17.3 10 16.6Z"/><path d="M14 9C17.5 8.6 20.4 6.6 22.8 3.2C22.6 6.8 21.2 9.4 19.4 10.6C20.6 10.7 21.6 10.5 22.4 10.1C21.4 12.7 19.4 14.1 17.2 14.3C18 14.9 18.8 15.2 19.6 15.3C17.6 16.9 15.6 17.3 14 16.6Z"/><path d="M12 8.6l1.15 2.35 2.6.38-1.88 1.83.44 2.59L12 14.53l-2.31 1.22.44-2.59-1.88-1.83 2.6-.38z"/></svg>';

module.exports = {
  PILOT_ICON,
  NAME_MAX,
  COLORS,
  pickColor,
  normalizeTopic,
  newTopic,
  ticketTopic,
  canHoldTopic,
  isClaudeSession,
  canPilot,
  pilotChildren,
  hasPilot,
  normalizeLedBy,
  ledByOf,
  leads,
  leadOf,
  reportsToLead,
  ledByAfterMessage,
  ledChildren,
  listTopics,
  topicAfterDrop,
  topicMenuItems,
  topicForSpawn,
  successorInGroup,
};
