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
 */

'use strict';

/**
 * @param {{ tabId: string, content: string }} data what the tool sent
 * @param {{ TerminalManager: Object, crew: { refuseSend: (id: any) => string|null } }} deps
 * @returns {{ ok: boolean, error?: string, refused?: string }} the tool's answer
 */
function sendForMcp(data, { TerminalManager, crew }) {
  const found = TerminalManager.getTabByTabId(data.tabId);
  const refusal = found ? crew.refuseSend(found.id) : null;
  if (refusal) return { ok: false, refused: 'finished', error: refusal };
  return TerminalManager.sendToTab(data.tabId, data.content, { background: true });
}

module.exports = { sendForMcp };
