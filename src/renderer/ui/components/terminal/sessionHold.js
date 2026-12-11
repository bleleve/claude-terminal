/**
 * A session another one put on hold: a topic's pilot telling one of its
 * sessions to stop and change nothing until it writes again (`tab_send` with
 * `hold`), or a session that sent its pilot a question for the user and waits
 * for the answer (`pilot_report` with `question`, services/PilotReports.js).
 *
 * Either way the session's turn ends and nothing runs, so without a mark its
 * tab read as a session at rest, or as a finished result to read: the user
 * could not tell a session that waits on its pilot from one that died. The
 * hold is put on the tab as `termData.onHold` and lasts until the next message
 * reaches the session (ChatView, where every message goes out: the pilot
 * writing again, or the user typing in the tab), which is what the session
 * itself waits for.
 *
 * The same words for the tab's tooltip, the chat's banner and the board.
 */

'use strict';

const { t } = require('../../../i18n');

/** Two bars: paused, not over. Not the dated wait's hourglass, which comes back on its own. */
const PAUSE_ICON = '<svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2"/><rect x="14" y="4.5" width="4" height="15" rx="1.2"/></svg>';

const KINDS = ['hold', 'question'];
const MAX_REASON = 200;

/**
 * A hold as the tab keeps it, or null for one that says nothing usable.
 *
 * Who asked is kept three ways: its tab's id (`by`), which a restart changes;
 * its conversation's id (`bySession`), which outlives the restart; and the
 * name its tab had (`byName`), for once that tab is closed.
 * @param {{ kind?: string, reason?: string, by?: string|null, bySession?: string|null, byName?: string, at?: number }|null|undefined} hold
 * @param {number} [now]
 * @returns {{ kind: 'hold'|'question', reason: string, by: string|null, bySession: string|null, byName: string, at: number }|null}
 */
function makeHold(hold, now = Date.now()) {
  if (!hold || typeof hold !== 'object') return null;
  const kind = KINDS.includes(hold.kind) ? hold.kind : 'hold';
  const reason = typeof hold.reason === 'string' ? hold.reason.replace(/\s+/g, ' ').trim().slice(0, MAX_REASON) : '';
  const id = (v) => (typeof v === 'string' && v ? v : null);
  return {
    kind,
    reason,
    by: id(hold.by),
    bySession: id(hold.bySession),
    byName: typeof hold.byName === 'string' ? hold.byName.trim().slice(0, 120) : '',
    at: Number.isFinite(hold.at) ? hold.at : now,
  };
}

/**
 * The open tab that put it on hold, or null once that tab is closed: by its
 * tab's id, else after a restart by its conversation's.
 */
function holderOf(held, terminals) {
  if (!held || !terminals || (!held.by && !held.bySession)) return null;
  let bySession = null;
  for (const [id, td] of terminals) {
    if (held.by && td?.tabId === held.by) return { id, td };
    if (!bySession && held.bySession && td?.claudeSessionId === held.bySession) bySession = { id, td };
  }
  return bySession;
}

/** Who holds it, by the name its tab has now (renamed since, closed since). */
function holderName(held, terminals) {
  const live = holderOf(held, terminals);
  return live?.td?.name || held?.byName || '';
}

/** The first line: who it waits on, and for what kind of thing. */
function holdHead(held, name = held?.byName || '') {
  if (!held) return '';
  if (held.kind === 'question') return name ? t('sessionHold.question', { name }) : t('sessionHold.questionNoName');
  return name ? t('sessionHold.hold', { name }) : t('sessionHold.holdNoName');
}

/** The tab's tooltip: who, why, and what ends it. */
function holdTitle(held, name) {
  if (!held) return '';
  return [holdHead(held, name), held.reason, t('sessionHold.resumes')].filter(Boolean).join('\n');
}

module.exports = { PAUSE_ICON, makeHold, holderOf, holderName, holdHead, holdTitle };
