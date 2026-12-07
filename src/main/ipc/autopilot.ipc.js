/**
 * Autopilot IPC: the packs of agents and their proposals
 * (services/AutopilotService.js, design/autopilot.md).
 *
 * Every handler answers; none throws into the renderer. A proposal is only
 * ever applied by `autopilot:confirm`, on the user's click: this stage has no
 * AUTO.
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
  ipcMain.handle('autopilot:confirm', guard(({ requestId }) => autopilot.confirm(requestId)));
  ipcMain.handle('autopilot:dismiss', guard(({ requestId }) => autopilot.dismiss(requestId)));
}

module.exports = { registerAutopilotHandlers };
