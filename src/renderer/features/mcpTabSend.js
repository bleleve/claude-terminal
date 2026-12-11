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
 * A send can put the session on hold (`hold`: why, in a line): the tab then
 * shows it waits on the sending tab (`callerTabId`, stamped by the sender's
 * hook) until the next message reaches it (terminal/sessionHold.js). Only a
 * chat says so: a terminal tab cannot tell the user's typing apart, so
 * nothing would ever lift it.
 */

'use strict';

/**
 * @param {{ tabId: string, content: string, hold?: string, callerTabId?: string }} data what the tool sent
 * @param {{ TerminalManager: Object, crew: { refuseSend: (id: any) => string|null } }} deps
 * @returns {{ ok: boolean, error?: string, refused?: string, held?: boolean }} the tool's answer
 */
function sendForMcp(data, { TerminalManager, crew }) {
  const found = TerminalManager.getTabByTabId(data.tabId);
  const refusal = found ? crew.refuseSend(found.id) : null;
  if (refusal) return { ok: false, refused: 'finished', error: refusal };
  const reason = typeof data.hold === 'string' ? data.hold.trim() : '';
  const hold = reason && found?.data?.mode === 'chat' ? holdFrom(reason, data.callerTabId, TerminalManager) : null;
  const res = TerminalManager.sendToTab(data.tabId, data.content, { background: true, ...(hold ? { hold } : {}) });
  return hold && res?.ok ? { ...res, held: true } : res;
}

/** The hold the send carries, named after the tab that asked (its name now, kept in case it closes). */
function holdFrom(reason, callerTabId, TerminalManager) {
  const by = typeof callerTabId === 'string' && callerTabId ? callerTabId : null;
  const caller = by ? TerminalManager.getTabByTabId(by) : null;
  return { kind: 'hold', reason, by, bySession: caller?.data?.claudeSessionId || null, byName: caller?.data?.name || '' };
}

module.exports = { sendForMcp };
