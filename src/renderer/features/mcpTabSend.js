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
 * unnamed. A terminal tab gets the text as typed, and so does a slash command.
 */

'use strict';

const { formatMessage, parseRelayed } = require('../ui/components/chat/relayedReports');

/**
 * Whether the tab `from` pilots the topic the tab `to` is in.
 * @param {{ id: any, data: Object }|null} from
 * @param {{ data: Object }} to
 * @param {{ pilotOf?: (topicId: string) => any }} TerminalManager
 */
function pilotsTopicOf(from, to, TerminalManager) {
  const topicId = to?.data?.topic?.id;
  if (!from || !topicId || from.data?.topic?.id !== topicId) return false;
  const pilot = typeof TerminalManager.pilotOf === 'function' ? TerminalManager.pilotOf(topicId) : null;
  return pilot != null && String(pilot) === String(from.id);
}

/**
 * A session's text for a chat session, framed with who sent it; a command
 * stays a command, and a report or message already framed stays as it is.
 * @param {string} text
 * @param {{ sender: 'pilot'|'session', from?: string, tab?: string }} who
 * @returns {string}
 */
function framed(text, who) {
  if (!text.trim() || text.trimStart().startsWith('/') || parseRelayed(text)) return text;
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
  return framed(text, {
    sender: pilotsTopicOf(from, to, TerminalManager) ? 'pilot' : 'session',
    from: from?.data?.name || '',
    tab: from ? callerTabId : '',
  });
}

/**
 * @param {{ tabId: string, content: string, callerTabId?: string }} data what the tool sent
 * @param {{ TerminalManager: Object, crew: { refuseSend: (id: any) => string|null } }} deps
 * @returns {{ ok: boolean, error?: string, refused?: string }} the tool's answer
 */
function sendForMcp(data, { TerminalManager, crew }) {
  const found = TerminalManager.getTabByTabId(data.tabId);
  const refusal = found ? crew.refuseSend(found.id) : null;
  if (refusal) return { ok: false, refused: 'finished', error: refusal };
  return TerminalManager.sendToTab(data.tabId, framedFor(data.content, found, data.callerTabId, TerminalManager), { background: true });
}

module.exports = { sendForMcp, framedFor, framed };
