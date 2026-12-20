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
 *     click, the project's whole pack with a switch and the ASK/AUTO chip
 *     for each agent, and the Mechanic's relay to remote sessions (the
 *     Cockpit's, so a pack is set from the session it drives), then what they looked at and did for this session (the
 *     journal's lines for its tab) and what they wait for;
 *   - above the composer, the crew's proposals about this session, with
 *     Confirm and Set aside, like the board's;
 *   - a line in the conversation when an agent acted on it, alone or on the
 *     user's Confirm, so the message the Mechanic sends is not taken for the
 *     user's; and in a pilot, a line when the Mechanic proposed, notified or
 *     sent a fix for one of the sessions it leads, whose tab alone gets it.
 *
 * A sibling of ChatView, like chat/pilotReports.js: it owns its listeners
 * and its destroy().
 */

'use strict';

const { t } = require('../../../i18n');
const { escapeHtml } = require('../../../utils');
const A = require('../../../../shared/autopilot');
const { autopilotState } = require('../../../state/autopilot.state');
const journal = require('../../../state/autopilotJournal.state');
const { companionSvg } = require('../companion');
const { suggestionHtml, handleSuggestionClick, agentLabel, proposalSummary, remoteRowHtml } = require('./autopilotSuggestion');

/**
 * Whether a journal line is said in the conversation: the agent did something
 * to this session, alone or on the user's Confirm. An outcome the user gave on
 * the card themselves is not: their answer is already there, and the agent
 * sent nothing.
 */
const noticed = (e) => e.event === 'handled' || ((e.event === 'unchanged' || e.event === 'changed') && e.by === 'confirm');

/**
 * Whether the Mechanic's journal line about a session is said in its pilot's
 * conversation too: it proposed a fix there, notified the user, or sent one.
 * The Mechanic answers a pull request in one tab only, the session's, and the
 * pilot is where the user follows the topic. Not while it waits for the
 * session to rest: that says nothing yet.
 */
const toldToPilot = (e) => e.kind === 'pr' && (e.event === 'proposed' || e.event === 'notified' || noticed(e));

/** The pilot's line for one of those, naming the session as its tab is called now. */
function childLine(e, sessionName) {
  const prop = e.proposal || {};
  const event = e.event === 'proposed' ? 'proposed' : e.event === 'notified' ? 'notified' : 'sent';
  const state = prop.code ? t(`autopilot.mechanic.state.${prop.code}`, { check: prop.check || 'CI', base: prop.base || 'main' }) : '';
  return t(`autopilot.session.child.${event}`, { agent: agentLabel(e), session: sessionName || prop.session || '', number: prop.pr?.number ?? '', state });
}

const api = () => window.electron_api?.autopilot;

/**
 * @param {Object} deps
 * @param {HTMLElement} deps.dockEl above the composer: the crew's proposals
 * @param {HTMLElement} deps.chipEl in the footer: the agents on duty
 * @param {() => any} deps.getTerminalId
 * @param {(text: string) => void} [deps.onNotice] a line in the conversation
 * @param {() => void} [deps.onOpenJournal] show this session's dossiers (the side panel's Agents section)
 */
function createAutopilotSession({ dockEl, chipEl, getTerminalId, onNotice = () => {}, onOpenJournal = null }) {
  const crew = () => require('../../../services/AutopilotCrew');
  const terminals = () => require('../../../state/terminals.state');
  const mountedAt = Date.now();
  const said = new Set();
  let destroyed = false;
  let lastDock = null;
  let lastChip = null;
  let popover = null;

  const td = () => {
    const id = getTerminalId();
    return id != null ? terminals().getTerminal(id) : null;
  };
  const projectIdOf = (data) => data?.parentProjectId || data?.project?.id || null;

  /** The project's whole pack, the agents of it switched on, and whether the pack is on shift. */
  function packOf(store, projectId) {
    if (!store || !projectId) return { pack: [], agents: [], onShift: false };
    const pack = A.packFor(store, projectId);
    return { pack, agents: pack.filter((a) => a.enabled), onShift: store.onShift !== false };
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
    const { pack, agents, onShift } = packOf(store, projectIdOf(data));
    const lines = data?.tabId ? journal.eventsForTab(data.tabId, 20) : [];
    const key = `${onShift}|${pack.map((a) => `${a.id}:${a.enabled ? 1 : 0}:${a.mode}`).join(',')}|${lines.length}|${lines[0]?.at || 0}`;
    if (key === lastChip) return;
    lastChip = key;
    // With every agent off the chip stays: it is where they are switched back on.
    if (!pack.length) { chipEl.hidden = true; chipEl.innerHTML = ''; closePopover(); return; }
    chipEl.hidden = false;
    chipEl.dataset.offShift = String(!onShift);
    chipEl.dataset.off = String(!agents.length);
    const awake = onShift && agents.length > 0;
    const faces = (agents.length ? agents : pack).slice(0, 3).map((a) => companionSvg({ template: a.template, id: a.id, state: awake ? 'awake' : 'asleep', size: 14 })).join('');
    const label = !onShift ? t('autopilot.session.offShift') : agents.length ? t('autopilot.session.onDuty', { count: agents.length }) : t('autopilot.session.noneOn');
    chipEl.innerHTML = `${faces}<span class="chat-autopilot-chip-label">${escapeHtml(label)}</span>${lines.length ? `<span class="chat-autopilot-chip-count">${lines.length}</span>` : ''}`;
    chipEl.title = t('autopilot.session.chipTitle');
    if (popover) renderPopover();
  }

  /** One agent of the pack: who, what it answers, its mode and its switch, as on the Cockpit. */
  function agentRowHtml(a, onShift) {
    const name = agentLabel({ template: a.template, agentName: a.name });
    const other = a.mode === 'auto' ? 'ask' : 'auto';
    return `<li data-agent-id="${escapeHtml(a.id)}"${a.enabled ? '' : ' class="off"'}>
      ${companionSvg({ template: a.template, id: a.id, state: onShift && a.enabled ? 'awake' : 'asleep', size: 18 })}
      <div class="chat-autopilot-pop-who"><b>${escapeHtml(name)}</b><span>${escapeHtml(a.kinds.map((k) => t(`autopilot.kind.${k}`)).join(' · '))}</span></div>
      <button type="button" class="autopilot-mode" data-mode="${escapeHtml(a.mode)}" data-next="${other}" title="${escapeHtml(t(`autopilot.modeTitle.${a.mode}`))}">${escapeHtml(t(`autopilot.mode.${a.mode}`))}</button>
      <label class="autopilot-switch" title="${escapeHtml(t(a.enabled ? 'autopilot.turnOff' : 'autopilot.turnOn'))}">
        <input type="checkbox" class="autopilot-toggle" ${a.enabled ? 'checked' : ''} aria-label="${escapeHtml(name)}">
        <span class="autopilot-switch-track"></span>
      </label>
      ${remoteRowHtml(a)}
    </li>`;
  }

  /** The project's pack, switchable, and what the agents did for this session. */
  function renderPopover() {
    const data = td();
    const { store } = autopilotState.get();
    const { pack, onShift } = packOf(store, projectIdOf(data));
    const lines = data?.tabId ? journal.eventsForTab(data.tabId, 5) : [];
    const Journal = require('../AutopilotJournal');
    // A redraw follows every switch: keep the keyboard where it was.
    const focused = popover.contains(document.activeElement) ? document.activeElement : null;
    const refocus = focused && { agentId: focused.closest('[data-agent-id]')?.dataset.agentId, cls: focused.classList[0] };
    popover.innerHTML = `
      ${onShift ? '' : `<div class="chat-autopilot-pop-off"><span>${escapeHtml(t('autopilot.session.offShiftLong'))}</span><button type="button" class="chat-autopilot-pop-shift">${escapeHtml(t('autopilot.startShift'))}</button></div>`}
      <div class="chat-autopilot-pop-head">${escapeHtml(t('autopilot.session.agents'))}</div>
      <ul class="chat-autopilot-pop-agents">${pack.map((a) => agentRowHtml(a, onShift)).join('')}</ul>
      <div class="chat-autopilot-pop-head">${escapeHtml(t('autopilot.session.forThisSession'))}</div>
      ${lines.length
        ? `<ol class="ap-journal-list">${lines.map((e) => `<li class="ap-journal-row" data-event="${escapeHtml(e.event)}"><span class="ap-journal-who">${companionSvg({ template: e.template, id: e.agentId, size: 16, state: e.event === 'waiting' ? 'asleep' : 'awake' })}</span><span class="ap-journal-body"><span class="ap-journal-line"><b>${escapeHtml(agentLabel(e))}</b> ${escapeHtml(t(`autopilot.journal.event.${e.event}`))}<span class="ap-journal-what">${escapeHtml(Journal.whatText(e))}</span></span>${e.subject ? `<span class="ap-journal-subject">${escapeHtml(e.subject)}</span>` : ''}</span><span></span><time class="ap-journal-when">${escapeHtml(new Date(e.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</time></li>`).join('')}</ol>`
        : `<div class="ap-journal-empty">${escapeHtml(t('autopilot.session.nothingYet'))}</div>`}
      ${onOpenJournal ? `<button type="button" class="chat-autopilot-pop-all">${escapeHtml(t('autopilot.session.allDecisions'))}</button>` : ''}`;
    if (refocus?.cls) {
      const row = refocus.agentId ? [...popover.querySelectorAll('[data-agent-id]')].find((el) => el.dataset.agentId === refocus.agentId) : popover;
      row?.getElementsByClassName(refocus.cls)[0]?.focus();
    }
  }

  /** The pack is the project's: a switch here is the Cockpit's switch for that project. */
  function onPopClick(e) {
    if (e.target.closest('.chat-autopilot-pop-shift')) { api()?.setShift(true); return; }
    if (e.target.closest('.chat-autopilot-pop-all')) { closePopover(); onOpenJournal?.(); return; }
    const mode = e.target.closest('.autopilot-mode');
    const agentId = mode?.closest('[data-agent-id]')?.dataset.agentId;
    const projectId = projectIdOf(td());
    if (agentId && projectId) api()?.setMode({ projectId, agentId, mode: mode.dataset.next });
  }
  function onPopChange(e) {
    const remote = e.target.closest('.autopilot-remote-toggle');
    if (remote) {
      const agentId = remote.closest('[data-agent-id]')?.dataset.agentId;
      const projectId = projectIdOf(td());
      if (agentId && projectId) api()?.setRemoteFixes({ projectId, agentId, enabled: remote.checked });
      return;
    }
    const toggle = e.target.closest('.autopilot-toggle');
    const agentId = toggle?.closest('[data-agent-id]')?.dataset.agentId;
    const projectId = projectIdOf(td());
    if (agentId && projectId) api()?.setAgentEnabled({ projectId, agentId, enabled: toggle.checked });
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
    popover.addEventListener('click', onPopClick);
    popover.addEventListener('change', onPopChange);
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
    for (const e of journal.eventsForTab(data.tabId, 10).reverse()) {
      const key = `${e.at}|${e.agentId}|${e.event}`;
      if (e.at < mountedAt || said.has(key) || !noticed(e)) continue;
      said.add(key);
      const what = e.proposal ? proposalSummary({ proposal: e.proposal }) : '';
      onNotice(t(e.event === 'handled' ? 'autopilot.session.didAlone' : 'autopilot.session.didOnConfirm', { agent: agentLabel(e), what }));
    }
    noticeLed(data, store);
  }

  /**
   * A line for what the Mechanic did about a session this tab leads: the one
   * whose done report it hears (services/PilotReports.js childOf), so a
   * sub-pilot hears of the sessions it briefed and the topic's pilot of the
   * others.
   */
  function noticeLed(data, store) {
    const id = getTerminalId();
    if (id == null || !data.topic) return;
    let all = null;
    for (const e of journal.latestEvents(30).reverse()) {
      if (e.at < mountedAt || !e.tabId || e.tabId === data.tabId || !toldToPilot(e)) continue;
      const key = `led|${e.at}|${e.agentId}|${e.event}|${e.tabId}`;
      if (said.has(key)) continue;
      all = all || terminals().terminalsState.get().terminals;
      const child = [...all.entries()].find(([, other]) => other?.tabId === e.tabId);
      if (!child) continue;
      const lead = require('../../../services/PilotReports').childOf(child[0]);
      if (!lead || String(lead.pilotId) !== String(id)) continue;
      said.add(key);
      onNotice(childLine(e, child[1].name));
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
  // The chip's count and the lines in the conversation follow the journal.
  const unsubscribeJournal = journal.autopilotJournalState.subscribe(() => { if (!destroyed) { drawChip(); noticeNew(); } });
  // The dock too: a crew proposal links the sessions whose result is unread,
  // and reading one is a change of the tabs, not of the Autopilot.
  const unsubscribeTabs = terminals().terminalsState.subscribe(() => { if (!destroyed) { drawDock(); drawChip(); } });
  draw();

  return {
    refresh: draw,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribe?.();
      unsubscribeJournal?.();
      unsubscribeTabs?.();
      closePopover();
      dockEl.removeEventListener('click', onDockClick);
      chipEl.removeEventListener('click', onChipClick);
    },
  };
}

module.exports = { createAutopilotSession };
