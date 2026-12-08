/**
 * The reports a pilot's ticket sessions sent up (services/PilotReports.js),
 * drawn above the pilot's composer until the user deals with each: a ticket
 * and a session of its own in the topic, a message to the pilot, or nothing.
 *
 * Above the composer rather than in the transcript: a report is something
 * to act on, not part of the conversation, and the transcript's pruner
 * (TranscriptPruner) may unmount anything far enough up it.
 */

'use strict';

const { t } = require('../../../i18n');
const { escapeHtml } = require('../../../utils');

/**
 * @param {{ hostEl: HTMLElement, getTerminalId: () => any }} deps
 */
function createPilotReports({ hostEl, getTerminalId }) {
  const { terminalsState } = require('../../../state/terminals.state');
  const Reports = require('../../../services/PilotReports');
  const containers = new Map(); // connectionId → [{ id, name }] once read, 'loading' meanwhile
  const busy = new Set(); // reports whose action is running
  let lastKey = null;
  let destroyed = false;

  const reports = () => {
    const id = getTerminalId();
    return id != null ? Reports.reportsOf(id) : [];
  };

  const toast = (opts) => {
    try { require('../Toast').showToast(opts); } catch (e) { /* no toast host */ }
  };

  function containerSelect(r) {
    const list = containers.get(r.from?.connectionId);
    if (!Array.isArray(list) || list.length < 2) return '';
    return `<select class="pilot-report-container" aria-label="${escapeHtml(t('pilotReports.container'))}">${
      list.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')
    }</select>`;
  }

  function cardHtml(r) {
    const from = r.from?.ticket || r.from?.name || '';
    const disabled = busy.has(r.id) ? ' disabled' : '';
    return `<div class="pilot-report${r.kind === 'pr' ? ' refused-pr' : ''}" data-id="${escapeHtml(r.id)}">
      <div class="pilot-report-head">${escapeHtml(t(r.kind === 'pr' ? 'pilotReports.headPr' : r.kind === 'done' ? 'pilotReports.headDone' : 'pilotReports.head', { session: from }))}</div>
      ${r.title ? `<div class="pilot-report-title">${escapeHtml(r.title)}</div>` : ''}
      ${r.details ? `<div class="pilot-report-details">${escapeHtml(r.details)}</div>` : ''}
      ${r.head ? `<div class="pilot-report-branch">${escapeHtml(t('pilotReports.branch', { branch: r.head }))}</div>` : ''}
      <div class="pilot-report-actions">
        ${r.from?.connectionId ? `${containerSelect(r)}<button type="button" class="pilot-report-btn primary" data-act="session"${disabled}>${escapeHtml(t('pilotReports.openSession'))}</button>` : ''}
        <button type="button" class="pilot-report-btn" data-act="send"${disabled}>${escapeHtml(t('pilotReports.sendToPilot'))}</button>
        <button type="button" class="pilot-report-btn" data-act="dismiss"${disabled}>${escapeHtml(t('pilotReports.dismiss'))}</button>
      </div>
    </div>`;
  }

  function loadContainers(connectionId) {
    if (!connectionId || containers.has(connectionId)) return;
    containers.set(connectionId, 'loading');
    Reports.containersFor(connectionId).then((list) => {
      containers.set(connectionId, list);
      draw();
    });
  }

  function draw() {
    if (destroyed) return;
    const list = reports();
    // The tabs' state changes all the time; the cards only when this does.
    const key = JSON.stringify([
      list.map((r) => r.id),
      [...busy],
      list.map((r) => { const c = containers.get(r.from?.connectionId); return Array.isArray(c) ? c.length : 0; }),
    ]);
    if (key === lastKey) return;
    lastKey = key;
    hostEl.hidden = !list.length;
    hostEl.innerHTML = list.map(cardHtml).join('');
    for (const r of list) loadContainers(r.from?.connectionId);
  }

  async function onClick(e) {
    const btn = e.target.closest('[data-act]');
    const card = btn?.closest('.pilot-report');
    const reportId = card?.dataset.id;
    const id = getTerminalId();
    if (!reportId || id == null || busy.has(reportId)) return;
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
      const report = Reports.reportsOf(id).find((r) => r.id === reportId);
      const list = containers.get(report?.from?.connectionId);
      const containerId = card.querySelector('.pilot-report-container')?.value
        || (Array.isArray(list) && list.length === 1 ? list[0].id : null);
      busy.add(reportId);
      draw();
      try {
        const res = await Reports.openSession(id, reportId, { containerId });
        toast({ type: 'success', message: t('pilotReports.opened', { key: res.issue?.key || '' }) });
      } catch (err) {
        toast({ type: 'error', message: t('pilotReports.failed', { error: err.message }) });
      } finally {
        busy.delete(reportId);
        draw();
      }
    }
  }

  hostEl.addEventListener('click', onClick);
  const unsubscribe = terminalsState.subscribe(draw);
  draw();

  return {
    destroy() {
      destroyed = true;
      unsubscribe();
      hostEl.removeEventListener('click', onClick);
    },
  };
}

module.exports = { createPilotReports };
