/**
 * A tab opened over MCP (`terminal_create`, through the tabs/triggers
 * pipeline): in the background, in its project, and in a topic.
 *
 * The topic is what makes a session another one spawns findable: a session
 * asked to relaunch the work of a topic opens tabs that belong in it, and
 * before this they landed outside every group. By default the new tab joins
 * the caller's topic (terminal/topics.js topicForSpawn); the caller is known
 * for a chat session, whose call the app stamps on its way (PilotGuard). The
 * answer says which topic it joined, or why none, so the model can tell the
 * user rather than assume.
 *
 * Its first prompt (the brief) is the calling session's, not the user's: a
 * chat session gets it framed as that session's message, from its topic's
 * pilot or from another session (features/mcpTabSend.js), like every later one.
 * A session of the topic that is not its pilot leads the sessions it opens
 * there (`ledBy`, terminal/topics.js): they are its own, and it pilots them.
 */

'use strict';

const { topicForSpawn, canPilot, normalizeTopic, ledByOf } = require('../ui/components/terminal/topics');
const { framed } = require('./mcpTabSend');

/** A ticket key at the start of a tab's name ("ENG-312 Canary pin"), as a pilot names a ticket's session. */
const KEY_AT_START = /^\s*([A-Z][A-Z0-9]{0,9}-\d{1,7})\b/;

/**
 * How long the ticket lookup may hold the new tab back. The MCP tool gives up
 * on its answer after 15 s and a tracker request has no timeout of its own,
 * so a tracker that stopped answering would otherwise fail the call, have the
 * agent try again, and open a second tab when the first lookup returned.
 */
const TICKET_LOOKUP_TIMEOUT_MS = 5000;

/**
 * The ticket a new session works on, linked to it at once as the Tickets
 * tab would: the key the caller passed, else the one its name starts with.
 * Looked up in the caller's own tracker first, then in every one connected.
 *
 * When a key the caller passed cannot be linked, the note says why, because
 * the model reads it and relays it: "no tracker is connected" and "this
 * ticket does not exist" call for different next steps.
 * @returns {Promise<{ link: { ref: string, connectionId: string, title: string }|null, key: string|null, note: string|null }>}
 */
async function ticketFor(data, caller, issueTrackers, { timeoutMs = TICKET_LOOKUP_TIMEOUT_MS } = {}) {
  const given = typeof data.ticket === 'string' ? data.ticket.trim().toUpperCase() : '';
  const key = given || (typeof data.name === 'string' ? (data.name.match(KEY_AT_START)?.[1] || '') : '');
  if (!key) return { link: null, key: null, note: null };
  let timer = null;
  const late = new Promise((resolve) => {
    timer = setTimeout(() => resolve({
      link: null,
      key,
      note: given ? `Ticket ${key} could not be linked: the tracker did not answer within ${Math.round(timeoutMs / 1000)} s. The session was opened without it.` : null,
    }), timeoutMs);
  });
  try {
    return await Promise.race([lookUp(key, given, caller, issueTrackers), late]);
  } finally {
    clearTimeout(timer);
  }
}

async function lookUp(key, given, caller, issueTrackers) {
  const bridge = issueTrackers?.getIssue ? issueTrackers : null;
  // Null when the list could not be read: then nothing says none is connected.
  let connections = bridge ? null : [];
  if (bridge) {
    try {
      const res = await bridge.connections();
      if (res?.ok && Array.isArray(res.connections)) connections = res.connections.filter((c) => c.available);
    } catch (e) { /* none readable */ }
    const ids = [...new Set([caller?.ticketConnectionId, ...(connections || []).map((c) => c.id)].filter(Boolean))];
    for (const connectionId of ids) {
      const res = await bridge.getIssue(connectionId, key).catch(() => null);
      if (res?.ok && res.issue) return { link: { ref: res.issue.ref, connectionId, title: res.issue.title || '' }, key, note: null };
    }
  }
  // A key it was told to link and could not find is worth saying; one read
  // off a name that only looks like a key is not.
  if (!given) return { link: null, key, note: null };
  const note = connections && connections.length === 0
    ? `No ticket tracker is connected in Claude Terminal (Settings > Tickets), so ticket ${key} could not be linked: the session was opened without it.`
    : `Ticket ${key} was not found in any connected tracker: the session was opened without it.`;
  return { link: null, key, note };
}

/**
 * @param {Object} data what the tool sent: projectId, mode, skipPermissions,
 *   name, prompt, topic, callerTabId
 * @param {Object} deps
 * @param {(id: string) => Object|null} deps.getProject
 * @param {{ createTerminal: Function }} deps.TerminalManager
 * @param {() => Map} deps.getTerminals the open tabs
 * @param {() => boolean} deps.skipPermissionsSetting the user's global setting
 * @returns {Promise<Object>} the tool's response
 */
async function createTabForMcp(data, { getProject, TerminalManager, getTerminals, skipPermissionsSetting, issueTrackers = null, updateTerminal = null }) {
  const project = getProject(data.projectId);
  if (!project) return { ok: false, error: `Project not found: ${data.projectId}` };
  const mode = data.mode === 'chat' ? 'chat' : 'terminal';
  // Honor bypass-permissions: prefer the explicit MCP flag, fall back to the
  // user's global setting (same default as creating a tab from the UI).
  // `_createChatTerminal` applies per-project overrides on top.
  const skipPermissions = typeof data.skipPermissions === 'boolean' ? data.skipPermissions : !!skipPermissionsSetting();
  const topic = topicForSpawn(data, getTerminals());
  const existingTabIds = new Set(Array.from(getTerminals().values()).map(t => t.tabId).filter(Boolean));
  const callerEntry = data.callerTabId ? Array.from(getTerminals().entries()).find(([, td]) => td.tabId === data.callerTabId) || null : null;
  const caller = callerEntry ? callerEntry[1] : null;
  // Whether the session opening it pilots the topic it joins.
  const pilotId = topic?.id && typeof TerminalManager.pilotOf === 'function' ? TerminalManager.pilotOf(topic.id) : null;
  const pilots = !!callerEntry && pilotId != null && String(pilotId) === String(callerEntry[0]);
  // Another session of that topic opening a session in it leads that one,
  // as its sub-pilot (topics.js leads): its brief is a pilot's, the child
  // tells it when its work lands or waits on it (done, ready) and owes it a
  // word; its questions and found work still go to the topic's pilot. A design session inside a topic another
  // session pilots, briefing sessions of its own, had their reports sent to
  // that pilot instead, and nothing watched them for it. Only in a topic that
  // has a pilot: a pilot is the user's choice, and in a topic without one
  // (a group of tabs) no session reports to another.
  const leads = !pilots && pilotId != null && mode === 'chat' && !!topic?.id && canPilot(caller) && normalizeTopic(caller.topic)?.id === topic.id;
  const sender = pilots || leads ? 'pilot' : 'session';
  const brief = mode === 'chat' && typeof data.prompt === 'string'
    ? framed(data.prompt, { sender, ...(leads ? { lead: true } : {}), from: caller?.name || '', tab: caller ? data.callerTabId : '' })
    : data.prompt;
  // Only a Claude session works on a ticket. A plain terminal told to link
  // one says it did not, rather than drop the key without a word.
  const given = typeof data.ticket === 'string' ? data.ticket.trim().toUpperCase() : '';
  const ticket = mode === 'chat' ? await ticketFor(data, caller, issueTrackers)
    : { link: null, key: null, note: given ? `A ticket is only linked to a Claude session (mode "chat"): this terminal tab was opened without ${given}.` : null };

  // In the background: an agent's tab never takes the user off theirs, nor
  // off the project on screen, nor out of the field they type in.
  const id = await TerminalManager.createTerminal(project, {
    mode,
    runClaude: mode === 'chat',
    skipPermissions,
    background: true,
    ...(data.name ? { name: data.name, nameCustom: true } : {}),
    ...(data.prompt ? { initialPrompt: brief } : {}),
    ...(topic ? { topic } : {}),
    ...(ticket.link ? { initialTickets: [ticket.link] } : {}),
    // Led by the session that opened it, its sub-pilot: recorded as it joins
    // the topic, so its tab is drawn with its lead named.
    ...(leads ? { ledBy: ledByOf(caller) } : {}),
  });
  // A ticket's session, as one opened from the Tickets tab: what the crew,
  // the pilot's reports and the pull request rules read (TicketSessions.launch).
  if (id != null && ticket.link && updateTerminal) updateTerminal(id, { ticketRef: ticket.link.ref, ticketConnectionId: ticket.link.connectionId });

  const terminals = getTerminals();
  let created = id != null ? terminals.get(id) : null;
  if (!created?.tabId) {
    created = Array.from(terminals.values()).find(td => td.tabId && !existingTabIds.has(td.tabId) && td.project?.id === project.id) || null;
  }
  if (!created?.tabId) return { ok: false, error: 'Tab was created but tabId could not be resolved' };
  // Who opened it: while it works, what it sends back will wake its opener,
  // which may rest meanwhile (services/PilotStalls.js helperAtWork). Read only
  // as a turn ends, never drawn: no redraw to notify.
  if (data.callerTabId) created.openedBy = data.callerTabId;

  // What it joined, read back from the tab: a plain shell cannot hold one.
  const joined = created.topic?.name || null;
  let topicNote = null;
  if (!joined && topic) topicNote = 'This kind of tab cannot be in a topic.';
  else if (!joined && !data.topic && !data.callerTabId) topicNote = 'Not in a topic: the calling session could not be told apart (only a chat session can pass its topic on).';
  return {
    ok: true, tabId: created.tabId, mode, projectId: project.id, skipPermissions, topic: joined,
    ...(topicNote ? { topicNote } : {}),
    ...(ticket.link ? { ticket: ticket.key } : {}),
    ...(ticket.note ? { ticketNote: ticket.note } : {}),
  };
}

module.exports = { createTabForMcp, ticketFor, KEY_AT_START, TICKET_LOOKUP_TIMEOUT_MS };
