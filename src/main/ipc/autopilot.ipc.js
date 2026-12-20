/**
 * Autopilot IPC: the packs of agents and their proposals
 * (services/AutopilotService.js, design/autopilot.md).
 *
 * Every handler answers; none throws into the renderer. From here a proposal
 * is only applied by `autopilot:confirm`, on the user's click; an agent in
 * AUTO applies its own in AutopilotService, and `autopilot:set-mode` is the
 * only way into AUTO. The crew acts in the renderer and only reports here
 * (`crew-record`, `crew-handled`).
 */

'use strict';

const { ipcMain } = require('electron');
const autopilot = require('../services/AutopilotService');

function guard(fn) {
  return async (_e, args = {}) => {
    try {
      return await fn(args || {});
    } catch (err) {
      return { success: false, error: err && err.message ? err.message : String(err) };
    }
  };
}

function registerAutopilotHandlers() {
  ipcMain.handle('autopilot:state', guard(() => ({ success: true, ...autopilot.state() })));
  ipcMain.handle('autopilot:set-shift', guard(({ onShift }) => autopilot.setOnShift(onShift)));
  ipcMain.handle('autopilot:set-agent-enabled', guard((args) => autopilot.setAgentEnabled(args)));
  ipcMain.handle('autopilot:add-agent', guard((args) => autopilot.addAgent(args)));
  ipcMain.handle('autopilot:remove-agent', guard((args) => autopilot.removeAgent(args)));
  ipcMain.handle('autopilot:set-mode', guard((args) => autopilot.setAgentMode(args)));
  ipcMain.handle('autopilot:set-remote-fixes', guard((args) => autopilot.setRemoteFixes(args)));
  ipcMain.handle('autopilot:decline-auto', guard((args) => autopilot.declineAuto(args)));
  ipcMain.handle('autopilot:add-lesson', guard((args) => autopilot.addLesson(args)));
  ipcMain.handle('autopilot:remove-lesson', guard((args) => autopilot.removeLesson(args)));
  // Rules suggested from the user's corrections: returned, never added here.
  ipcMain.handle('autopilot:suggest-lessons', guard((args) => autopilot.suggestLessons(args)));
  ipcMain.handle('autopilot:crew-record', guard((args) => autopilot.crewRecord(args)));
  ipcMain.handle('autopilot:crew-handled', guard((args) => autopilot.crewHandled(args)));
  ipcMain.handle('autopilot:crew-waiting', guard((args) => autopilot.crewWaiting(args)));
  ipcMain.handle('autopilot:crew-notified', guard((args) => autopilot.crewNotified(args)));
  // A finished session's unread result, read before the Ground crew closes it.
  ipcMain.handle('autopilot:triage-result', guard((args) => autopilot.triageResult(args)));
  ipcMain.handle('autopilot:confirm', guard(({ requestId }) => autopilot.confirm(requestId)));
  ipcMain.handle('autopilot:dismiss', guard(({ requestId }) => autopilot.dismiss(requestId)));
  // A topic's report to its pilot (renderer PilotReports): the Navigator
  // proposes on it, and hears back what became of it.
  ipcMain.handle('autopilot:report-raised', guard((args) => autopilot.onReport(args)));
  ipcMain.handle('autopilot:report-settled', guard((args) => autopilot.reportSettled(args)));
  // The decision journal: read whole once, then followed through
  // `autopilot-journal-event`; tabs are named by the renderer, which sees them.
  ipcMain.handle('autopilot:journal', guard(() => autopilot.journalList()));
  ipcMain.handle('autopilot:journal-label', guard((args) => autopilot.journalLabel(args)));
  // A correction the user sent from a dossier: written on that decision.
  ipcMain.handle('autopilot:journal-redirected', guard((args) => autopilot.journalRedirected(args)));
}

module.exports = { registerAutopilotHandlers };
