/**
 * "End shift": pause every automation that would run on its own, in one
 * click, and put back exactly those when the shift starts again.
 *
 * On duty is an enabled workflow whose trigger is not manual: a task on a
 * schedule or an event, or an advanced workflow on a cron, a hook, a
 * webhook... A manual workflow never runs by itself, so there is nothing to
 * pause. Runs already going are left to finish: ending a shift stops what
 * would start next, it does not cut a run in the middle of its work.
 *
 * The ids it paused are kept in settings (`endedShift: { at, ids }`), so the
 * shift survives a restart and starting it again re-enables only those. An
 * automation the user had switched off before the shift stays off, and one
 * they switched back on during it is left alone.
 */

'use strict';

const SETTING = 'endedShift';

/** Whether a workflow would run by itself right now. */
function isOnDuty(wf) {
  return !!wf && wf.enabled !== false && !!wf.trigger?.type && wf.trigger.type !== 'manual';
}

function settings() {
  return require('../state/settings.state');
}

/** The ended shift, or null while the automations are on duty. */
function getShift() {
  const shift = settings().getSetting(SETTING);
  return shift && Array.isArray(shift.ids) ? shift : null;
}

/**
 * Pause every automation on duty.
 * @param {Array<Object>} workflows
 * @param {(id: string, enabled: boolean) => Promise<{success?: boolean}>} enable
 * @returns {Promise<{ paused: string[], failed: string[] }>}
 */
async function endShift(workflows, enable, now = Date.now()) {
  const paused = [];
  const failed = [];
  for (const wf of workflows.filter(isOnDuty)) {
    const res = await enable(wf.id, false).catch((e) => ({ success: false, error: e?.message }));
    (res?.success ? paused : failed).push(wf.id);
  }
  // A shift ended twice keeps the first one's list: those are still the ones to restore.
  const previous = getShift();
  const ids = [...new Set([...(previous?.ids || []), ...paused])];
  settings().setSetting(SETTING, { at: previous?.at || now, ids });
  return { paused, failed };
}

/**
 * Put back on duty what the shift paused and is still off.
 * @returns {Promise<{ resumed: string[], failed: string[] }>}
 */
async function startShift(workflows, enable) {
  const shift = getShift();
  const resumed = [];
  const failed = [];
  if (shift) {
    for (const id of shift.ids) {
      const wf = workflows.find((w) => w.id === id);
      if (!wf || wf.enabled !== false) continue; // deleted, or already back on
      const res = await enable(id, true).catch((e) => ({ success: false, error: e?.message }));
      (res?.success ? resumed : failed).push(id);
    }
  }
  // What could not be resumed stays listed, so the next start tries again.
  settings().setSetting(SETTING, failed.length ? { at: shift.at, ids: failed } : null);
  return { resumed, failed };
}

module.exports = { isOnDuty, getShift, endShift, startShift, SETTING };
