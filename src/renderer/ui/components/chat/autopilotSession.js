/**
 * The Autopilot, seen from a session.
 *
 * "I see nothing on the session side" was the complaint: the Navigator's
 * proposals sat on a question's card, but the crew's (the Mechanic's prompt
 * for a pull request, the Ground crew's close) only showed on the dashboard's
 * board, and nothing in a session said an agent watched it at all. Three
 * things here, all read from the same state the board and the Cockpit use:
 *
 *   - a chip in the footer: the agents on duty for this project, and on a
 *     click, what they looked at and did for this session (the journal's
 *     lines for its tab) and what they wait for;
 *   - above the composer, the crew's proposals about this session, with
 *     Confirm and Set aside, like the board's;
 *   - a line in the conversation when an agent acted on it, alone or on the
 *     user's Confirm, so the message the Mechanic sends is not taken for the
 *     user's.
 *
 * A sibling of ChatView, like chat/pilotReports.js: it owns its listeners
 * and its destroy().
 */

'use strict';

const { t } = require('../../../i18n');
const { escapeHtml } = require('../../../utils');
const A = require('../../../../shared/autopilot');
const { autopilotState } = require('../../../state/autopilot.state');
const { companionSvg } = require('../companion');
const { suggestionHtml, handleSuggestionClick, agentLabel, proposalSummary } = require('./autopilotSuggestion');

/** Events of the journal said in the conversation: the agent did something to this session. */
const NOTICED = ['handled', 'unchanged', 'changed'];

/**
 * @param {Object} deps
 * @param {HTMLElement} deps.dockEl above the composer: the crew's proposals
 * @param {HTMLElement} deps.chipEl in the footer: the agents on duty
 * @param {() => any} deps.getTerminalId
 * @param {(text: string) => void} [deps.onNotice] a line in the conversation
 */
function createAutopilotSession({ dockEl, chipEl, getTerminalId, onNotice = () => {} }) {
  const crew = () => require('../../../services/AutopilotCrew');
  const terminals = () => require('../../../state/terminals.state');
  const mountedAt = Date.now();
  const noticed = new Set();
  let destroyed = false;
  let lastDock = null;
  let lastChip = null;
  let popover = null;

  const td = () => {
    const id = getTerminalId();
    return id != null ? terminals().getTerminal(id) : null;
  };
  const projectIdOf = (data) => data?.parentProjectId || data?.project?.id || null;

  /** The project's agents switched on, and whether the pack is on shift. */
  function onDuty(store, projectId) {
    if (!store || !projectId) return { agents: [], onShift: false };
    return { agents: A.packFor(store, projectId).filter((a) => a.enabled), onShift: store.onShift !== false };
  }

  function drawDock() {
    const id = getTerminalId();
    const proposals = id != null ? crew().proposalsForTab(id) : [];
    const html = proposals.map((p) => `<div class="chat-autopilot-card">${suggestionHtml(p)}</div>`).join('');
    if (html === lastDock) return;
    lastDock = html;
    dockEl.innerHTML = html;
    dockEl.hidden = !html;
  }

  function drawChip() {
    const data = td();
    const { store } = autopilotState.get();
    const { agents, onShift } = onDuty(store, projectIdOf(data));
    const lines = data?.tabId ? A.journalFor(store, { tabId: data.tabId, limit: 20 }) : [];
    const key = `${onShift}|${agents.map((a) => a.id + a.mode).join(',')}|${lines.length}|${lines[0]?.at || 0}`;
    if (key === lastChip) return;
    lastChip = key;
    if (!agents.length) { chipEl.hidden = true; chipEl.innerHTML = ''; return; }
    chipEl.hidden = false;
    chipEl.dataset.offShift = String(!onShift);
    const faces = agents.slice(0, 3).map((a) => companionSvg({ template: a.template, id: a.id, state: onShift ? 'awake' : 'asleep', size: 14 })).join('');
    chipEl.innerHTML = `${faces}<span class="chat-autopilot-chip-label">${escapeHtml(onShift ? t('autopilot.session.onDuty', { count: agents.length }) : t('autopilot.session.offShift'))}</span>${lines.length ? `<span class="chat-autopilot-chip-count">${lines.length}</span>` : ''}`;
    chipEl.title = t('autopilot.session.chipTitle');
    if (popover) renderPopover();
  }

  /** What the agents did for this session, and who is on duty. */
  function renderPopover() {
    const data = td();
    const { store } = autopilotState.get();
    const { agents, onShift } = onDuty(store, projectIdOf(data));
    const lines = data?.tabId ? A.journalFor(store, { tabId: data.tabId, limit: 20 }) : [];
    const Journal = require('../AutopilotJournal');
    popover.innerHTML = `
      <div class="chat-autopilot-pop-head">${escapeHtml(onShift ? t('autopilot.session.watching') : t('autopilot.session.offShiftLong'))}</div>
      <ul class="chat-autopilot-pop-agents">${agents.map((a) => `<li>${companionSvg({ template: a.template, id: a.id, state: onShift ? 'awake' : 'asleep', size: 18 })}<b>${escapeHtml(agentLabel({ template: a.template, agentName: a.name }))}</b><span>${escapeHtml(a.kinds.map((k) => t(`autopilot.kind.${k}`)).join(' · '))}</span><span class="chat-autopilot-pop-mode">${escapeHtml(a.mode.toUpperCase())}</span></li>`).join('')}</ul>
      <div class="chat-autopilot-pop-head">${escapeHtml(t('autopilot.session.forThisSession'))}</div>
      ${lines.length
        ? `<ol class="ap-journal-list">${lines.map((e) => `<li class="ap-journal-row" data-event="${escapeHtml(e.event)}"><span class="ap-journal-who">${companionSvg({ template: e.template, id: e.agentId, size: 16, state: e.event === 'waiting' ? 'asleep' : 'awake' })}</span><span class="ap-journal-body"><span class="ap-journal-line"><b>${escapeHtml(agentLabel(e))}</b> ${escapeHtml(t(`autopilot.journal.event.${e.event}`))}<span class="ap-journal-what">${escapeHtml(Journal.whatText(e))}</span></span>${e.subject ? `<span class="ap-journal-subject">${escapeHtml(e.subject)}</span>` : ''}</span><span></span><time class="ap-journal-when">${escapeHtml(new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</time></li>`).join('')}</ol>`
        : `<div class="ap-journal-empty">${escapeHtml(t('autopilot.session.nothingYet'))}</div>`}`;
  }

  function closePopover() {
    popover?.remove();
    popover = null;
    document.removeEventListener('mousedown', onOutside, true);
  }
  function onOutside(e) {
    if (popover && !popover.contains(e.target) && !chipEl.contains(e.target)) closePopover();
  }
  function onChipClick(e) {
    e.stopPropagation();
    if (popover) { closePopover(); return; }
    popover = document.createElement('div');
    popover.className = 'chat-autopilot-pop';
    renderPopover();
    document.body.appendChild(popover);
    const r = chipEl.getBoundingClientRect();
    popover.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 380))}px`;
    popover.style.bottom = `${Math.max(8, window.innerHeight - r.top + 6)}px`;
    document.addEventListener('mousedown', onOutside, true);
  }

  /** A line in the conversation for what an agent did to this session since it opened. */
  function noticeNew() {
    const data = td();
    const { store } = autopilotState.get();
    if (!data?.tabId || !store) return;
    for (const e of A.journalFor(store, { tabId: data.tabId, limit: 10 }).reverse()) {
      const key = `${e.at}|${e.agentId}|${e.event}`;
      if (e.at < mountedAt || noticed.has(key) || !NOTICED.includes(e.event)) continue;
      noticed.add(key);
      const what = e.proposal ? proposalSummary({ proposal: e.proposal }) : '';
      onNotice(t(e.event === 'handled' ? 'autopilot.session.didAlone' : 'autopilot.session.didOnConfirm', { agent: agentLabel(e), what }));
    }
  }

  const draw = () => {
    if (destroyed) return;
    drawDock();
    drawChip();
    noticeNew();
  };

  const onDockClick = (e) => { handleSuggestionClick(e); };
  dockEl.addEventListener('click', onDockClick);
  chipEl.addEventListener('click', onChipClick);
  const unsubscribe = autopilotState.subscribe(draw);
  const unsubscribeTabs = terminals().terminalsState.subscribe(drawChip);
  draw();

  return {
    refresh: draw,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe?.();
      unsubscribeTabs?.();
      closePopover();
      dockEl.removeEventListener('click', onDockClick);
      chipEl.removeEventListener('click', onChipClick);
    },
  };
}

module.exports = { createAutopilotSession };
