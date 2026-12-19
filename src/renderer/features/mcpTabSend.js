/**
 * A message an agent sends to a tab over MCP (`tab_send`, through the
 * tabs/triggers pipeline), in the background.
 *
 * Not to a session whose work is over: while the Ground crew's proposal to
 * close it waits on the user, the send is refused and the agent is told why
 * and what to do instead (AutopilotCrew.refuseSend). It is checked here, on
 * the one path every agent's send takes, rather than in a session's
 * PreToolUse hook (main/services/PilotGuard.js): a Claude session in a plain
 * terminal tab sends through here too and has no such hook, and the crew's
 * verdict lives in this process.
 *
 * To a chat tab, it goes framed as a message from another session
 * (chat/relayedReports.js): the session reading it knows the user did not
 * write it, and the chat draws it apart from the user's prompts. Who sent it
 * comes from the tab PilotGuard stamped on the call; a session without that
 * hook (a Claude session in a terminal tab) is still another session, only
 * unnamed: it can pass any callerTabId and pose as another session, never as
 * the user. A terminal tab gets the text as typed, and so does a slash command.
 *
 * A send can put the session on hold (`hold`: why, in a line): the tab then
 * shows it waits on the sending tab (`callerTabId`, stamped by the sender's
 * hook) until the next message reaches it (terminal/sessionHold.js). Only a
 * chat says so: a terminal tab cannot tell the user's typing apart, so
 * nothing would ever lift it.
 *
 * A send from the topic's pilot to a session another session leads hands the
 * end of that session's work to the topic's pilot, until its lead writes to it
 * again (terminal/topics.js ledByAfterMessage): read before the message lifts
 * a question's hold, which the pilot only answers.
 */

'use strict';

const { formatMessage } = require('../ui/components/chat/relayedReports');
const { leads, ledByAfterMessage } = require('../ui/components/terminal/topics');

/**
 * How the tab `from` pilots the tab `to`: 'pilot' when it pilots the topic
 * `to` is in, 'lead' when it leads `to` there, as the session of that topic
 * that opened it (terminal/topics.js leads), else null. Only in a topic that
 * has a pilot: without one, nobody leads anybody.
 * @param {{ id: any, data: Object }|null} from
 * @param {{ data: Object }} to
 * @param {{ pilotOf?: (topicId: string) => any }} TerminalManager
 * @returns {'pilot'|'lead'|null}
 */
function pilotsTopicOf(from, to, TerminalManager) {
  const topicId = to?.data?.topic?.id;
  if (!from || !topicId || from.data?.topic?.id !== topicId) return null;
  // No pilot in the topic, no one leads there either (topics.js hasPilot).
  const pilot = typeof TerminalManager.pilotOf === 'function' ? TerminalManager.pilotOf(topicId) : null;
  if (pilot == null) return null;
  if (String(pilot) === String(from.id)) return 'pilot';
  return leads(from.data, to.data) ? 'lead' : null;
}

/*
 * A slash command: a slash, a name (`compact`, `plugin:install`) and nothing
 * else in that first word. A message opening on a path ("/tmp/x.log shows
 * the failure") is a message, and goes framed like any other.
 */
const SLASH_COMMAND = /^\/[a-z][\w:-]*(?:\s|$)/i;

/**
 * A session's text for a chat session, framed with who sent it. A command
 * stays a command. Anything else is framed from the sender the app stamped,
 * even text that is already a frame (a message or a report): a session could
 * otherwise write a frame naming anyone, the user included, and it would
 * arrive from them. Inside the new frame, the old one is only text
 * (relayedReports.js neutralises its tags).
 * @param {string} text
 * @param {{ sender: 'pilot'|'session', from?: string, tab?: string, lead?: boolean }} who
 * @returns {string}
 */
function framed(text, who) {
  if (!text.trim() || SLASH_COMMAND.test(text.trimStart())) return text;
  return formatMessage({ text, ...who });
}

/**
 * The text a session sends a tab: framed with who sent it for a chat tab,
 * as typed for a terminal.
 * @param {string} content what the agent wrote
 * @param {{ id: any, data: Object }|null} to the tab it goes to
 * @param {string|null|undefined} callerTabId the sending tab, when stamped
 * @param {Object} TerminalManager
 * @returns {string}
 */
function framedFor(content, to, callerTabId, TerminalManager) {
  const text = String(content ?? '');
  if (to?.data?.mode !== 'chat') return text;
  const from = callerTabId ? TerminalManager.getTabByTabId(callerTabId) : null;
  const role = pilotsTopicOf(from, to, TerminalManager);
  return framed(text, {
    sender: role ? 'pilot' : 'session',
    // Labelled as the session that opened it, not as the topic's pilot.
    ...(role === 'lead' ? { lead: true } : {}),
    from: from?.data?.name || '',
    tab: from ? callerTabId : '',
  });
}

/**
 * @param {{ tabId: string, content: string, hold?: string, callerTabId?: string }} data what the tool sent
 * @param {{ TerminalManager: Object, crew: { refuseSend: (id: any) => string|null } }} deps
 * @returns {{ ok: boolean, error?: string, refused?: string, held?: boolean }} the tool's answer
 */
function sendForMcp(data, { TerminalManager, crew }) {
  const found = TerminalManager.getTabByTabId(data.tabId);
  const refusal = found ? crew.refuseSend(found.id) : null;
  if (refusal) return { ok: false, refused: 'finished', error: refusal };
  const text = framedFor(data.content, found, data.callerTabId, TerminalManager);
  const reason = typeof data.hold === 'string' ? data.hold.trim() : '';
  const hold = reason && found?.data?.mode === 'chat' ? holdFrom(reason, data.callerTabId, TerminalManager) : null;
  const from = data.callerTabId ? TerminalManager.getTabByTabId(data.callerTabId) : null;
  const ledBy = found ? ledByAfterMessage(from?.data, found.data) : undefined;
  const res = TerminalManager.sendToTab(data.tabId, text, { background: true, ...(hold ? { hold } : {}) });
  // Who wrote to it last: while it works on that, what it sends back will
  // wake the sender, which may rest meanwhile (services/PilotStalls.js
  // helperAtWork). Read only as a turn ends, never drawn: no redraw to notify.
  if (res?.ok && data.callerTabId && data.callerTabId !== data.tabId) {
    const target = TerminalManager.getTabByTabId(data.tabId)?.data;
    if (target) target.briefedBy = data.callerTabId;
  }
  if (res?.ok && ledBy !== undefined) {
    require('../state/terminals.state').updateTerminal(found.id, { ledBy });
    // Its tab says whether the topic's pilot took the end of its work over.
    TerminalManager.refreshLedMarks?.();
    try { require('../services/TerminalSessionService').saveTerminalSessions(); } catch (e) { /* saved with the next change */ }
  }
  return hold && res?.ok ? { ...res, held: true } : res;
}

/** The hold the send carries, named after the tab that asked (its name now, kept in case it closes). */
function holdFrom(reason, callerTabId, TerminalManager) {
  const by = typeof callerTabId === 'string' && callerTabId ? callerTabId : null;
  const caller = by ? TerminalManager.getTabByTabId(by) : null;
  return { kind: 'hold', reason, by, bySession: caller?.data?.claudeSessionId || null, byName: caller?.data?.name || '' };
}

module.exports = { sendForMcp, framedFor, framed };
