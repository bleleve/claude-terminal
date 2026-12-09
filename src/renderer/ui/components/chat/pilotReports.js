/**
 * The reports a pilot's ticket sessions sent up (services/PilotReports.js),
 * drawn above the pilot's composer until the user deals with each: a ticket
 * and a session of its own in the topic, a message to the pilot, or nothing.
 * A report handed to the pilot while it waits on the user stays here, held,
 * until that prompt is answered, and says so.
 *
 * Above the composer rather than in the transcript: a report is something
 * to act on, not part of the conversation, and the transcript's pruner
 * (TranscriptPruner) may unmount anything far enough up it.
 */

'use strict';

const { t } = require('../../../i18n');
const { escapeHtml } = require('../../../utils');
const { autopilotState, proposalFor } = require('../../../state/autopilot.state');
const { suggestionHtml, handleSuggestionClick } = require('./autopilotSuggestion');

/**
 * @param {{ hostEl: HTMLElement, getTerminalId: () => any }} deps
 */
function createPilotReports({ hostEl, getTerminalId }) {
  const { terminalsState } = require('../../../state/terminals.state');
  const Reports = require('../../../services/PilotReports');
  let lastKey = null;
  let destroyed = false;

  const reports = () => {
    const id = getTerminalId();
    return id != null ? Reports.reportsOf(id) : [];
  };

  const toast = (opts) => {
    try { require('../Toast').showToast(opts); } catch (e) { /* no toast host */ }
  };

  // What a report is, at a glance: the icon on its left and the few words
  // after the session's name. The full sentence stays as the line's tooltip.
  const KIND = {
    report: { icon: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>', from: 'pilotReports.fromOutside', head: 'pilotReports.head' },
    pr: { icon: '<path d="M12 8v5"/><path d="M12 16.5v.5"/><circle cx="12" cy="12" r="9"/>', from: 'pilotReports.fromPr', head: 'pilotReports.headPr' },
    done: { icon: '<path d="m5 12 5 5 9-10"/>', from: 'pilotReports.fromDone', head: 'pilotReports.headDone' },
  };

  function cardHtml(r) {
    const from = r.from?.ticket || r.from?.name || '';
    const kind = KIND[r.kind] || KIND.report;
    // A ticket and a session being made for it, from its button or the
    // Navigator's Confirm: the step it is at takes the Navigator's line, so
    // a Confirm cannot be clicked twice, and the run says what it waits on.
    const step = Reports.stepOf(r.id);
    const disabled = step ? ' disabled' : '';
    // Held: already handed to Claude here, it goes once the open prompt is
    // answered (services/PilotReports.js). Nothing left to decide but to drop it.
    const held = !!r.held;
    // The first action that takes the report further is the filled one,
    // unless the Navigator proposes: then its Confirm is the one.
    const proposal = held ? null : proposalFor(`report:${r.id}`);
    const ready = proposal?.status === 'ready';
    const primary = ready ? null : r.from?.connectionId ? 'session' : 'send';
    const suggestion = step
      ? `<div class="pilot-report-progress" role="status"><span class="pilot-report-spinner" aria-hidden="true"></span>${escapeHtml(t(`pilotReports.step.${step}`))}</div>`
      : suggestionHtml(proposal);
    // The Navigator's proposal spans the card, and the user's own way out of
    // it sits below it, beside the report: never squeezed in alongside it.
    return `<div class="pilot-report" data-kind="${r.kind === 'pr' || r.kind === 'done' ? r.kind : 'report'}" data-id="${escapeHtml(r.id)}"${held ? ' data-held="true"' : ''}>
      <span class="pilot-report-icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${kind.icon}</svg></span>
      <div class="pilot-report-main">
        ${suggestion ? `<div class="pilot-report-autopilot">${suggestion}</div>` : ''}
        <div class="pilot-report-row">
          <div class="pilot-report-body">
            <div class="pilot-report-head" title="${escapeHtml(t(kind.head, { session: from }))}"><strong>${escapeHtml(from)}</strong> · ${escapeHtml(t(kind.from))}</div>
            ${r.title ? `<div class="pilot-report-title">${escapeHtml(r.title)}</div>` : ''}
            ${r.details ? `<div class="pilot-report-details">${escapeHtml(r.details)}</div><button type="button" class="pilot-report-more" data-act="more" hidden>${escapeHtml(t('pilotReports.more'))}</button>` : ''}
            ${r.head ? `<div class="pilot-report-branch">${escapeHtml(t('pilotReports.branch', { branch: r.head }))}</div>` : ''}
            ${held ? `<div class="pilot-report-held">${escapeHtml(t('pilotReports.held'))}</div>` : ''}
          </div>
          <div class="pilot-report-actions">
            ${!held && r.from?.connectionId ? `<button type="button" class="pilot-report-btn${primary === 'session' ? ' primary' : ''}" data-act="session"${disabled}>${escapeHtml(t('pilotReports.openSession'))}</button>` : ''}
            ${held ? '' : `<button type="button" class="pilot-report-btn${primary === 'send' ? ' primary' : ''}" data-act="send"${disabled}>${escapeHtml(t(r.kind === 'done' ? 'pilotReports.nextStep' : 'pilotReports.sendToPilot'))}</button>`}
            <button type="button" class="pilot-report-btn" data-act="dismiss"${disabled}>${escapeHtml(t('pilotReports.dismiss'))}</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  /** "Show more" only under a paragraph its two lines cut, read once laid out. */
  function markLongDetails() {
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
    raf(() => {
      for (const details of hostEl.querySelectorAll('.pilot-report-details')) {
        const more = details.nextElementSibling;
        if (more?.classList.contains('pilot-report-more')) more.hidden = details.scrollHeight <= details.clientHeight + 1;
      }
    });
  }

  function draw() {
    if (destroyed) return;
    const list = reports();
    // The tabs' state changes all the time; the cards only when this does.
    const key = JSON.stringify([
      list.map((r) => r.id + (r.held ? ':held' : '')),
      // The Navigator's line on each card follows its proposal.
      list.map((r) => { const p = proposalFor(`report:${r.id}`); return p ? [p.status, p.proposal?.decision || null, p.held?.reason || null] : null; }),
      list.map((r) => Reports.stepOf(r.id)),
    ]);
    if (key === lastKey) return;
    lastKey = key;
    hostEl.hidden = !list.length;
    hostEl.innerHTML = list.map(cardHtml).join('');
    markLongDetails();
  }

  async function onClick(e) {
    // Confirm or Dismiss on the Navigator's line: main applies or sets it aside.
    if (handleSuggestionClick(e)) return;
    const btn = e.target.closest('[data-act]');
    const card = btn?.closest('.pilot-report');
    if (btn?.dataset.act === 'more' && card) {
      const open = card.classList.toggle('expanded');
      btn.textContent = t(open ? 'pilotReports.less' : 'pilotReports.more');
      return;
    }
    const reportId = card?.dataset.id;
    const id = getTerminalId();
    if (!reportId || id == null || Reports.stepOf(reportId)) return;
    const act = btn.dataset.act;
    if (act === 'dismiss') {
      Reports.remove(id, reportId);
      return;
    }
    if (act === 'send') {
      try {
        Reports.sendToPilot(id, reportId);
      } catch (err) {
        toast({ type: 'error', message: t('pilotReports.failed', { error: err.message }) });
      }
      return;
    }
    if (act === 'session') {
      try {
        // The ticket goes in the reporting session's own ticket's team.
        const res = await Reports.openSession(id, reportId);
        if (res) toast({ type: 'success', message: t('pilotReports.opened', { key: res.issue?.key || '' }) });
      } catch (err) {
        toast({ type: 'error', message: t('pilotReports.failed', { error: err.message }) });
      }
    }
  }

  hostEl.addEventListener('click', onClick);
  const unsubscribe = terminalsState.subscribe(draw);
  const unsubscribeAutopilot = autopilotState.subscribe(draw);
  const unsubscribeBusy = Reports.onBusyChange(draw);
  draw();

  return {
    destroy() {
      destroyed = true;
      unsubscribe();
      unsubscribeAutopilot();
      unsubscribeBusy();
      hostEl.removeEventListener('click', onClick);
    },
  };
}

module.exports = { createPilotReports };
