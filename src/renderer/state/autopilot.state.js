/**
 * The renderer's copy of the Autopilot (design/autopilot.md): the packs as
 * main stores them, and the proposals standing for prompts sessions wait on,
 * by request id. Main owns both; this mirrors them for the dashboard's strip,
 * the board's cards and the session's cards.
 *
 * `handled` keeps the last proposals the Autopilot applied (alone in AUTO, or
 * on the user's Confirm) after main let them go, so the session's card can
 * still say who answered.
 */

'use strict';

const { State } = require('./State');

const autopilotState = new State({ store: null, proposals: {}, handled: {}, loadFailed: false });
const HANDLED_KEPT = 50;

let _wired = false;

function apply(snapshot) {
  if (!snapshot) return;
  // The crew's proposals are the renderer's own (services/AutopilotCrew.js): main's snapshot has none.
  const proposals = Object.fromEntries(Object.entries(autopilotState.get().proposals || {}).filter(([, p]) => p?.plan));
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
  api.onProposalCleared?.(({ requestId, applied } = {}) => {
    const { proposals: current, handled: before } = autopilotState.get();
    const proposals = { ...current };
    delete proposals[requestId];
    if (!applied) { autopilotState.set({ proposals }); return; }
    const handled = Object.fromEntries([...Object.entries(before || {}), [requestId, applied]].slice(-HANDLED_KEPT));
    autopilotState.set({ proposals, handled });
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

/** The proposal the Autopilot applied to a prompt now settled, or null. */
function handledFor(requestId) {
  return requestId ? autopilotState.get().handled?.[requestId] || null : null;
}

function _reset() {
  _wired = false;
  autopilotState.set({ store: null, proposals: {}, handled: {}, loadFailed: false });
}

module.exports = { autopilotState, initAutopilot, proposalFor, handledFor, _reset };
