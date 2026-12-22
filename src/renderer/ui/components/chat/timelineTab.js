/**
 * The session's Timeline tab: every moment the session needed a decision and
 * who took it, newest first (shared/session-timeline.js, drawn by
 * ui/components/AutopilotJournal.js in its `session` scope):
 *
 *   - what it asked the user, read from its transcript: each question with
 *     all its options and the ones picked (several, for a multiple choice),
 *     each plan and whether it went through, each action only the user could
 *     do and how it ended;
 *   - each tool's permission prompt the user answered, which the transcript
 *     does not keep and the journal does;
 *   - what the Autopilot's agents decided about it, alone (AUTO) or on the
 *     user's Confirm (ASK), and what they did to it on their own: the
 *     Mechanic's fixes, the Ground crew's landing, the reports it raised to
 *     its pilot.
 *
 * A conversation carried over on a summary (an account switch, a full context,
 * a long idle) spans several sessions: main reads them all, and the agents'
 * decisions are looked up under each of their ids.
 *
 * The transcript is read when the tab is first opened, and again once a turn
 * ends or a prompt is answered while it shows; a change while another tab
 * shows waits for this one to come back. Its badge counts the agents'
 * proposals about the session waiting for the user.
 */

'use strict';

const J = require('../../../../shared/autopilot-journal');
const journal = require('../../../state/autopilotJournal.state');

const RELOAD_DEBOUNCE_MS = 600;

/**
 * @param {Object} deps
 * @param {HTMLElement} deps.panelEl the tab's panel
 * @param {HTMLElement} deps.tabBtn the tab's button in the session's tab bar
 * @param {HTMLElement} deps.badgeEl the button's badge
 * @param {() => any} deps.getTerminalId
 * @param {() => string|null} deps.getProjectPath where the transcript is looked for
 * @param {() => string|null} deps.getCliSessionId the transcript's session id
 * @param {(dossier: Object) => void} [deps.onReveal] show a moment in the conversation
 * @param {() => void} [deps.onAvailable] the tab has something to show for the first time
 */
function createTimelineTab({ panelEl, tabBtn, badgeEl, getTerminalId, getProjectPath, getCliSessionId, onReveal = null, onAvailable = () => {} }) {
  let mounted = null;
  let destroyed = false;
  let shown = false;
  let available = false;
  let lastBadge = null;
  /** The transcript's moments, for the session id they were read from. */
  let items = [];
  let itemsFor = null;
  /** Every CLI session the conversation went through, as main found them. */
  let sessions = [];
  let stale = true;
  let loading = null;
  let reloadTimer = null;

  const tab = () => {
    const id = getTerminalId();
    if (id == null) return null;
    try {
      const td = require('../../../state/terminals.state').getTerminal(id);
      if (!td?.tabId) return null;
      const cliSessionId = td.claudeSessionId || getCliSessionId?.() || null;
      return { tabId: String(td.tabId), cliSessionId, sessionIds: [cliSessionId, ...sessions].filter(Boolean), topic: td.topic || null, name: td.name || null, projectId: td.parentProjectId || td.project?.id || null };
    } catch (e) {
      return null;
    }
  };

  const visible = () => shown && !panelEl.hidden;

  async function load() {
    const sessionId = getCliSessionId?.() || null;
    if (!sessionId) { items = []; sessions = []; itemsFor = null; stale = false; return; }
    if (loading) return loading;
    loading = (async () => {
      try {
        const res = await window.electron_api?.claude?.sessionDecisions?.({ projectPath: getProjectPath?.() || null, sessionId });
        if (!destroyed && res?.success !== false) {
          items = Array.isArray(res?.items) ? res.items : [];
          sessions = Array.isArray(res?.sessions) ? res.sessions : [];
          itemsFor = sessionId;
          stale = false;
        }
      } catch (e) {
        console.error('[Timeline] transcript unreadable:', e.message);
      } finally {
        loading = null;
      }
      if (!destroyed) mounted?.redraw();
    })();
    return loading;
  }

  /** Something may have moved in the transcript: read again now if the tab shows, else when it does. */
  function markStale() {
    stale = true;
    if (!available) update();
    if (!visible()) return;
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(load, RELOAD_DEBOUNCE_MS);
  }

  function update() {
    if (destroyed) return;
    const current = tab();
    const mine = current ? J.filterDecisions(journal.decisions(), { tabIds: journal.tabIdsOfSession(current.tabId, current.sessionIds) }) : [];
    const has = mine.length > 0 || !!getCliSessionId?.();
    if (has && !available) {
      available = true;
      tabBtn.hidden = false;
      onAvailable();
    }
    const pending = mine.filter((d) => d.status === 'pending').length;
    if (pending !== lastBadge) {
      lastBadge = pending;
      badgeEl.hidden = !pending;
      badgeEl.textContent = String(pending);
      tabBtn.title = pending ? require('../../../i18n').t('chat.timelinePending', { count: pending }) : '';
    }
    if (mounted?.isStale() && visible()) mounted.redraw();
  }

  const unsubscribe = journal.autopilotJournalState.subscribe(update);
  update();

  return {
    show() {
      shown = true;
      // Before drawing: a long conversation takes seconds to read, and says so.
      if (stale || itemsFor !== (getCliSessionId?.() || null)) load();
      if (!mounted) {
        mounted = require('../AutopilotJournal').mount(panelEl, {
          scope: 'session',
          getTab: tab,
          isActive: visible,
          timeline: { getItems: () => items, isLoading: () => !!loading, onReveal },
        });
      } else {
        mounted.redraw();
      }
    },
    hide() {
      shown = false;
    },
    /** The turn ended, or a prompt was answered: the transcript has more. */
    markStale,
    refresh: update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearTimeout(reloadTimer);
      unsubscribe?.();
      mounted?.dispose();
      mounted = null;
    },
  };
}

module.exports = { createTimelineTab };
