/**
 * The Autopilot's journal, on the Cockpit: what each agent looked at and did.
 *
 * "I do not know whether the Autopilot works, I see nothing" was the question
 * this answers. An agent that proposes nothing, waits for a session to rest,
 * holds an answer back or acts alone used to leave no trace anywhere; each of
 * those is now a line, newest first, with the session it was about.
 *
 * The lines are written by main (AutopilotService, `store.journal`, a week of
 * them) from the Navigator's prompts and from what the crew reports
 * (services/AutopilotCrew.js). This only draws them, live.
 */

'use strict';

const { t } = require('../../i18n');
const { escapeHtml } = require('../../utils');
const A = require('../../../shared/autopilot');
const { autopilotState } = require('../../state/autopilot.state');
const { companionSvg } = require('./companion');
const { agentLabel, proposalSummary, heldText } = require('./chat/autopilotSuggestion');

const LIMIT = 40;

/** When, as the user reads it: the time today, else the day and the time. */
function when(at, now = Date.now()) {
  const d = new Date(at);
  const today = new Date(now).toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** What the line says the agent made of it. */
function whatText(e) {
  if (e.event === 'waiting') {
    const code = e.proposal?.code;
    const act = code ? t(`autopilot.mechanic.${code}`, { session: e.proposal?.session || '', check: e.proposal?.check || 'CI', base: e.proposal?.base || 'main' }) : '';
    return act ? `${act} · ${t('autopilot.journal.waitsForRest')}` : t('autopilot.journal.waitsForRest');
  }
  // Told the user instead of asking a session: the subject line says which pull request.
  if (e.event === 'notified') return '';
  const summary = e.proposal ? proposalSummary({ proposal: e.proposal }) : '';
  if (e.event === 'held') {
    const why = heldText({ held: e.held });
    return [summary, why].filter(Boolean).join(' · ');
  }
  return summary;
}

/** The session a line is about, if it is still open: its terminal id. */
function openTabFor(tabId) {
  if (!tabId) return null;
  try {
    const found = require('../../state/terminals.state').getTerminalByTabId(tabId);
    return found ? { id: found.id, name: found.data?.name || '' } : null;
  } catch (e) {
    return null;
  }
}

function rowHtml(e, now) {
  const p = { template: e.template, agentName: e.agentName };
  const tab = openTabFor(e.tabId);
  const what = whatText(e);
  return `<li class="ap-journal-row" data-event="${escapeHtml(e.event)}">
    <span class="ap-journal-who">${companionSvg({ template: e.template, id: e.agentId, state: e.event === 'waiting' ? 'asleep' : 'awake', size: 20 })}</span>
    <span class="ap-journal-body">
      <span class="ap-journal-line"><b>${escapeHtml(agentLabel(p))}</b> ${escapeHtml(t(`autopilot.journal.event.${e.event}`))}${what ? `<span class="ap-journal-what">${escapeHtml(what)}</span>` : ''}</span>
      ${e.subject ? `<span class="ap-journal-subject">${escapeHtml(e.subject)}</span>` : ''}
    </span>
    ${tab ? `<button type="button" class="ap-journal-open" data-tab-ref="${escapeHtml(String(tab.id))}" title="${escapeHtml(t('autopilot.journal.open'))}">${escapeHtml(tab.name || t('autopilot.journal.open'))}</button>` : '<span></span>'}
    <time class="ap-journal-when" datetime="${new Date(e.at).toISOString()}">${escapeHtml(when(e.at, now))}</time>
  </li>`;
}

/**
 * The journal's HTML for a project (every project without one).
 * @param {Object|null} store
 * @param {{ projectId?: string|null, now?: number }} [opts]
 */
function journalHtml(store, { projectId = null, now = Date.now() } = {}) {
  const lines = A.journalFor(store, { projectId, limit: LIMIT });
  return `
    <div class="ap-journal-head">
      <h3>${escapeHtml(t('autopilot.journal.title'))}</h3>
      <span class="dash-muted">${escapeHtml(t('autopilot.journal.subtitle'))}</span>
    </div>
    ${lines.length
      ? `<ol class="ap-journal-list">${lines.map((e) => rowHtml(e, now)).join('')}</ol>`
      : `<div class="ap-journal-empty">${escapeHtml(t('autopilot.journal.empty'))}</div>`}`;
}

/**
 * Draw the journal into `host` and keep it current while the host is on the page.
 * @returns {() => void} dispose
 */
function mount(host, { projectId = null } = {}) {
  let disposed = false;
  const draw = () => {
    if (disposed) return;
    if (!host.isConnected) { dispose(); return; }
    host.innerHTML = journalHtml(autopilotState.get().store, { projectId });
  };
  const onClick = (e) => {
    const btn = e.target.closest?.('.ap-journal-open');
    if (!btn) return;
    const id = btn.dataset.tabRef;
    const terminals = require('../../state/terminals.state').terminalsState.get().terminals;
    const key = [...terminals.keys()].find((k) => String(k) === id);
    if (key !== undefined) require('./TerminalManager').revealTab?.(key);
  };
  host.classList.add('ap-journal');
  host.hidden = false;
  host.addEventListener('click', onClick);
  const unsubscribe = autopilotState.subscribe(draw);
  draw();
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe?.();
    host.removeEventListener('click', onClick);
  }
  return dispose;
}

module.exports = { mount, journalHtml, whatText };
