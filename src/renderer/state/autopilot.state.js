/**
 * The renderer's copy of the Autopilot (design/autopilot.md): the packs as
 * main stores them, and the proposals standing for prompts sessions wait on,
 * by request id. Main owns both; this mirrors them for the dashboard's strip,
 * the board's cards and the session's cards.
 */

'use strict';

const { State } = require('./State');

const autopilotState = new State({ store: null, proposals: {}, loadFailed: false });

let _wired = false;

function apply(snapshot) {
  if (!snapshot) return;
  const proposals = {};
  for (const p of snapshot.proposals || []) proposals[p.requestId] = p;
  autopilotState.set({ store: snapshot.store || null, proposals, loadFailed: !!snapshot.loadFailed });
}

/** Load once and follow main's changes. Resolves even without the bridge (tests, old builds). */
async function initAutopilot() {
  if (_wired) return;
  _wired = true;
  const api = window.electron_api?.autopilot;
  if (!api) return;
  api.onChanged?.((snapshot) => {
    // A pack changed: the proposals in flight are untouched.
    autopilotState.set({ store: snapshot?.store || null, loadFailed: !!snapshot?.loadFailed });
  });
  api.onProposal?.((p) => {
    if (!p?.requestId) return;
    autopilotState.set({ proposals: { ...autopilotState.get().proposals, [p.requestId]: p } });
  });
  api.onProposalCleared?.(({ requestId } = {}) => {
    const proposals = { ...autopilotState.get().proposals };
    delete proposals[requestId];
    autopilotState.set({ proposals });
  });
  try {
    const res = await api.state();
    if (res?.success !== false) apply(res);
  } catch (e) {
    console.error('[Autopilot] state unavailable:', e.message);
  }
}

/** The proposal standing for a prompt, or null. */
function proposalFor(requestId) {
  return requestId ? autopilotState.get().proposals[requestId] || null : null;
}

function _reset() {
  _wired = false;
  autopilotState.set({ store: null, proposals: {}, loadFailed: false });
}

module.exports = { autopilotState, initAutopilot, proposalFor, _reset };
