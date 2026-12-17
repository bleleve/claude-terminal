/**
 * The Autopilot on the dashboard (design/autopilot.md): a pack of agents and
 * what each has done.
 *
 * On the all-projects view it is the default pack, the one every project
 * starts from; on a project's dashboard, that project's pack, where an agent
 * of the default pack can be switched off for this project alone and agents
 * of its own added. Each agent has its switch, its mode and how many of its
 * proposals the user took as they were. End shift is one switch for every
 * pack: while it is off, no agent proposes anything.
 *
 * The mode chip switches ASK and AUTO. After a run of proposals taken as they
 * were, a line under the head suggests AUTO for the project that earned it,
 * naming the agent (and on the default pack, the project); it never switches
 * by itself, and "Not now" waits for another run. An agent in AUTO shows what
 * it answered alone today, and the head the day's total, listed on a click.
 * Each card reaches the rules the agent learnt (AutopilotLessons).
 *
 * Every card has the same four zones whatever it holds (see .autopilot-agent
 * in dashboard.css), so cards side by side line up and none changes height
 * when its state does: the suggestion lives outside them for that reason.
 *
 * Everything is main's (AutopilotService): this draws the autopilot state
 * and sends the user's changes back.
 */

'use strict';

const { t, getCurrentLanguage } = require('../../i18n');
const { escapeHtml } = require('../../utils');
const { autopilotState } = require('../../state/autopilot.state');
const A = require('../../../shared/autopilot');
const { companionSvg } = require('./companion');
const { proposalSummary, proposalDetail, remoteRowHtml } = require('./chat/autopilotSuggestion');
const { rulesOf, openRulesModal } = require('./AutopilotLessons');

const api = () => window.electron_api?.autopilot;

function projectName(projectId) {
  try {
    return require('../../state/projects.state').getProject(projectId)?.name || null;
  } catch (e) {
    return null;
  }
}

function agentName(agent) {
  return agent.name || (agent.template ? t(`autopilot.template.${agent.template}.name`) : t('autopilot.agent'));
}

function agentDescription(agent) {
  if (agent.template) return t(`autopilot.template.${agent.template}.description`);
  return agent.instructions;
}

/** Stats for an agent: one project's, or every project's summed for the default pack. */
function statsOf(store, projectId, agentId) {
  const sum = { proposed: 0, acceptedUnchanged: 0 };
  for (const [key, s] of Object.entries(store?.stats || {})) {
    const [pid, aid] = [key.slice(0, key.lastIndexOf(':')), key.slice(key.lastIndexOf(':') + 1)];
    if (aid !== agentId || (projectId && pid !== projectId)) continue;
    sum.proposed += s.proposed || 0;
    sum.acceptedUnchanged += s.acceptedUnchanged || 0;
  }
  return sum;
}

/**
 * What an agent has on its plate right now: a proposal being thought, and
 * how many wait for the user (the badge on its companion).
 */
function plateOf(proposals, projectId, agentId) {
  const mine = Object.values(proposals || {}).filter((p) => p.agentId === agentId && (!projectId || p.projectId === projectId));
  return { thinking: mine.some((p) => p.status === 'thinking'), ready: mine.filter((p) => p.status === 'ready').length };
}

/**
 * Where an agent earned AUTO and is still in ASK: this project, or on the
 * default pack, the first project that did. Null when nowhere.
 */
function autoEarned(store, projectId, agent) {
  const ids = projectId ? [projectId] : Object.keys(store.projects || {}).concat(
    Object.keys(store.stats || {}).map((k) => k.slice(0, k.lastIndexOf(':'))),
  );
  for (const pid of [...new Set(ids)]) {
    if (pid === A.EVERY_PROJECT || (!projectId && !projectName(pid))) continue;
    const here = A.agentIn(store, pid, agent.id);
    const stats = store.stats?.[A.statsKey(pid, agent.id)];
    if (here?.enabled && A.suggestsAuto(here, stats)) return { projectId: pid, streak: stats.streak };
  }
  return null;
}

/** On the default pack: the projects where an agent runs in AUTO through an override of its own. */
function autoProjects(store, agent) {
  if (agent.mode === 'auto') return [];
  return Object.entries(store.projects || {})
    .filter(([pid, p]) => p.overrides?.[agent.id]?.mode === 'auto' && projectName(pid))
    .map(([pid]) => projectName(pid));
}

/** The AUTO suggestion, one line under the head: it names the agent, since it is not on its card. */
function nudgeHtml(agent, earned, projectId) {
  const text = projectId
    ? t('autopilot.nudge.here', { count: earned.streak })
    : t('autopilot.nudge.there', { count: earned.streak, project: projectName(earned.projectId) || earned.projectId });
  const name = agentName(agent);
  return `<div class="autopilot-nudge" data-agent-id="${escapeHtml(agent.id)}" data-project-id="${escapeHtml(earned.projectId)}">
      <span class="autopilot-nudge-text" title="${escapeHtml(`${name} · ${text}`)}"><strong>${escapeHtml(name)}</strong> · ${escapeHtml(text)}</span>
      <button type="button" class="autopilot-btn autopilot-confirm autopilot-go-auto">${escapeHtml(t('autopilot.nudge.switch'))}</button>
      <button type="button" class="autopilot-btn autopilot-not-now">${escapeHtml(t('autopilot.nudge.notNow'))}</button>
    </div>`;
}

function percent(rate) {
  try {
    return new Intl.NumberFormat(getCurrentLanguage(), { style: 'percent', maximumFractionDigits: 0 }).format(rate);
  } catch (e) {
    return `${Math.round(rate * 100)}%`;
  }
}

function agentHtml(agent, store, projectId, proposals) {
  const stats = statsOf(store, projectId, agent.id);
  const plate = plateOf(proposals, projectId, agent.id);
  const state = !store.onShift || !agent.enabled ? 'asleep' : plate.thinking ? 'thinking' : 'awake';
  const meta = agent.mode === 'auto'
    ? t('autopilot.aloneToday', { count: A.handledToday(store.log, { projectId, agentId: agent.id }).length })
    : stats.proposed
      ? t('autopilot.stats', { right: stats.acceptedUnchanged, proposed: stats.proposed })
      : t('autopilot.statsNone');
  const measure = state === 'asleep' ? t('autopilot.asleep') : plate.thinking ? t('autopilot.thinking') : meta;
  // The share taken as proposed, in ASK: in AUTO nothing is proposed, it is answered.
  const rate = state === 'awake' && agent.mode !== 'auto' && stats.proposed ? stats.acceptedUnchanged / stats.proposed : null;
  // One span a kind; the line ends in an ellipsis rather than wrapping, the full list in its title.
  const kindNames = agent.kinds.map((k) => t(`autopilot.kind.${k}`));
  const kinds = kindNames.map((k) => `<span class="autopilot-agent-kind">${escapeHtml(k)}</span>`).join(' ');
  const removable = projectId ? agent.scope === 'project' : !agent.template;
  const rules = rulesOf(store, projectId, agent.id).length;
  // A rule of the app's has nothing to be taught.
  const teachable = !A.isRule(agent);
  const other = agent.mode === 'auto' ? 'ask' : 'auto';
  // The default pack's chip is the default: say where a project went AUTO on its own.
  const autoIn = projectId ? [] : autoProjects(store, agent);
  const autoInText = autoIn.length === 1 ? t('autopilot.autoInOne', { project: autoIn[0] }) : autoIn.length ? t('autopilot.autoInMany', { count: autoIn.length }) : '';
  // Where the agent is taught and where it is edited (or explained).
  const links = [
    teachable ? `<button type="button" class="autopilot-rules">${escapeHtml(rules ? t('autopilot.lessons.count', { count: rules }) : t('autopilot.lessons.none'))}</button>` : '',
    agent.template || agent.agentRef ? `<button type="button" class="autopilot-edit" title="${escapeHtml(t(teachable ? 'autopilot.editTitle' : 'autopilot.howTitle'))}">${escapeHtml(t(teachable ? 'autopilot.edit' : 'autopilot.how'))}</button>` : '',
  ].filter(Boolean).join('');
  return `<div class="autopilot-agent${agent.enabled ? '' : ' off'}" data-agent-id="${escapeHtml(agent.id)}" data-state="${state}" title="${escapeHtml(agentDescription(agent))}">
    <div class="autopilot-avatar">
      ${companionSvg({ template: agent.template, id: agent.id, state, size: 44 })}
      ${plate.ready ? `<span class="autopilot-badge" title="${escapeHtml(t('autopilot.readyCount', { count: plate.ready }))}">${plate.ready}</span>` : ''}
    </div>
    <span class="autopilot-agent-name">${escapeHtml(agentName(agent))}</span>
    <div class="autopilot-agent-controls">
      <button type="button" class="autopilot-mode" data-mode="${agent.mode}" data-next="${other}" title="${escapeHtml(t(`autopilot.modeTitle.${agent.mode}`))}">${escapeHtml(t(`autopilot.mode.${agent.mode}`))}</button>
      <label class="autopilot-switch" title="${escapeHtml(t(agent.enabled ? 'autopilot.turnOff' : 'autopilot.turnOn'))}">
        <input type="checkbox" class="autopilot-toggle" ${agent.enabled ? 'checked' : ''} aria-label="${escapeHtml(agentName(agent))}">
        <span class="autopilot-switch-track"></span>
      </label>
    </div>
    <div class="autopilot-agent-meta">
      ${autoInText ? `<span class="autopilot-auto-in" title="${escapeHtml(autoIn.join(', '))}">${escapeHtml(autoInText)}</span>` : ''}
      <span class="autopilot-agent-kinds" title="${escapeHtml(kindNames.join(' · '))}">${kinds}</span>
    </div>
    <div class="autopilot-agent-measure">
      <div class="autopilot-agent-measure-line">
        <span class="autopilot-agent-stats">${escapeHtml(measure)}</span>
        ${rate === null ? '' : `<span class="autopilot-agent-rate">${escapeHtml(percent(rate))}</span>`}
      </div>
      <div class="autopilot-meter${rate === null ? ' empty' : ''}"><span style="width:${rate === null ? 0 : Math.round(rate * 100)}%"></span></div>
    </div>
    <div class="autopilot-agent-foot">
      ${links ? `<div class="autopilot-agent-links">${links}</div>` : ''}
      ${remoteRowHtml(agent)}
      ${removable ? `<button type="button" class="autopilot-remove" title="${escapeHtml(t('autopilot.remove'))}" aria-label="${escapeHtml(t('autopilot.remove'))}">×</button>` : ''}
    </div>
  </div>`;
}

function stripHtml(store, projectId, proposals = {}) {
  const pack = projectId ? A.packFor(store, projectId) : store.defaults.agents.map((a) => ({ ...a, scope: 'default' }));
  const onDuty = pack.filter((a) => a.enabled).length;
  const scope = projectId ? t('autopilot.scopeProject') : t('autopilot.scopeDefault');
  const today = A.handledToday(store.log, { projectId }).length;
  const anyAuto = pack.some((a) => a.mode === 'auto');
  const nudges = store.onShift
    ? pack.filter((a) => a.enabled).map((a) => {
      const earned = autoEarned(store, projectId, a);
      return earned ? nudgeHtml(a, earned, projectId) : '';
    }).join('')
    : '';
  return `
    <div class="autopilot-head">
      <h3>${escapeHtml(t('autopilot.title'))}</h3>
      <span class="dash-muted">${escapeHtml(scope)} · ${escapeHtml(store.onShift ? t('autopilot.onDuty', { count: onDuty }) : t('autopilot.offShift'))}</span>
      ${today || anyAuto ? `<button type="button" class="autopilot-today"${today ? '' : ' disabled'}>${escapeHtml(t('autopilot.aloneToday', { count: today }))}</button>` : ''}
      <button type="button" class="autopilot-shift${store.onShift ? '' : ' ended'}">${escapeHtml(t(store.onShift ? 'autopilot.endShift' : 'autopilot.startShift'))}</button>
    </div>
    ${store.onShift ? '' : `<div class="autopilot-off">${escapeHtml(t('autopilot.offShiftBanner'))}</div>`}
    ${nudges ? `<div class="autopilot-nudges">${nudges}</div>` : ''}
    <div class="autopilot-agents">
      ${pack.map((a) => agentHtml(a, store, projectId, proposals)).join('')}
      <button type="button" class="autopilot-add">+ ${escapeHtml(t('autopilot.add'))}</button>
    </div>`;
}

/**
 * Draw a pack into `host` and keep it current until the host leaves the page.
 * @param {HTMLElement} host
 * @param {{ projectId?: string|null }} options null for the default pack
 * @returns {() => void} dispose
 */
function mount(host, { projectId = null } = {}) {
  let disposed = false;
  const draw = () => {
    if (!host.isConnected) { dispose(); return; }
    const { store, proposals } = autopilotState.get();
    host.hidden = !store;
    if (store) host.innerHTML = stripHtml(store, projectId, proposals);
  };
  const onClick = (e) => {
    const agentEl = e.target.closest('.autopilot-agent');
    const agentId = agentEl?.dataset.agentId;
    const nudge = e.target.closest('.autopilot-nudge');
    if (e.target.closest('.autopilot-shift')) {
      api()?.setShift(!autopilotState.get().store?.onShift);
    } else if (e.target.closest('.autopilot-add')) {
      openAddModal(projectId);
    } else if (e.target.closest('.autopilot-today')) {
      openTodayModal(projectId);
    } else if (nudge) {
      // AUTO where it was earned: on the default pack, that project only.
      const { agentId: nudgeAgent, projectId: where } = nudge.dataset;
      if (e.target.closest('.autopilot-go-auto')) api()?.setMode({ projectId: where, agentId: nudgeAgent, mode: 'auto' });
      else if (e.target.closest('.autopilot-not-now')) api()?.declineAuto({ projectId: where, agentId: nudgeAgent });
    } else if (!agentEl) {
      return;
    } else if (e.target.closest('.autopilot-remove')) {
      api()?.removeAgent({ projectId, agentId });
    } else if (e.target.closest('.autopilot-mode')) {
      api()?.setMode({ projectId, agentId, mode: e.target.closest('.autopilot-mode').dataset.next });
    } else if (e.target.closest('.autopilot-edit')) {
      openAgentsScreen(agentId, A.agentIn(autopilotState.get().store, projectId, agentId)?.agentRef || null);
    } else if (e.target.closest('.autopilot-rules')) {
      openRulesModal({ projectId, agentId, label: agentEl.querySelector('.autopilot-agent-name')?.textContent || agentId });
    }
  };
  const onChange = (e) => {
    const remote = e.target.closest('.autopilot-remote-toggle');
    if (remote) {
      const agentId = remote.closest('.autopilot-agent')?.dataset.agentId;
      if (agentId) api()?.setRemoteFixes({ projectId, agentId, enabled: remote.checked });
      return;
    }
    const toggle = e.target.closest('.autopilot-toggle');
    if (!toggle) return;
    const agentId = toggle.closest('.autopilot-agent')?.dataset.agentId;
    if (agentId) api()?.setAgentEnabled({ projectId, agentId, enabled: toggle.checked });
  };
  host.classList.add('autopilot-strip');
  host.addEventListener('click', onClick);
  host.addEventListener('change', onChange);
  const unsubscribe = autopilotState.subscribe(draw);
  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    host.removeEventListener('click', onClick);
    host.removeEventListener('change', onChange);
  }
  draw();
  return dispose;
}

/** What the agents answered alone today, newest first: the audit of AUTO. */
function todayHtml(store, projectId) {
  const entries = A.handledToday(store.log, { projectId }).reverse();
  if (!entries.length) return `<div class="dash-muted">${escapeHtml(t('autopilot.today.empty'))}</div>`;
  return `<ul class="autopilot-today-list">${entries.map((e) => {
    const name = e.agentName || (e.template ? t(`autopilot.template.${e.template}.name`) : t('autopilot.agent'));
    const time = new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const what = e.kind === 'question'
      ? Object.entries(e.proposal?.answers || {}).map(([q, a]) => `${q} ${a}`).join(' · ')
      : [proposalSummary({ proposal: e.proposal }), proposalDetail({ proposal: e.proposal })].filter(Boolean).join(' · ');
    return `<li class="autopilot-today-entry">
      <span class="autopilot-today-time">${escapeHtml(time)}</span>
      <span class="autopilot-today-who">${escapeHtml(name)}${projectId ? '' : ` · ${escapeHtml(projectName(e.projectId) || e.projectId)}`}</span>
      <span class="autopilot-today-what">${escapeHtml(what)}</span>
    </li>`;
  }).join('')}</ul>`;
}

function openTodayModal(projectId) {
  const { createModal, showModal, closeModal } = require('./Modal');
  const store = autopilotState.get().store;
  if (!store) return;
  showModal(createModal({
    id: 'autopilot-today-modal',
    title: t('autopilot.today.title'),
    size: 'medium',
    content: todayHtml(store, projectId),
    buttons: [{ label: t('common.close'), action: 'cancel', onClick: (m) => closeModal(m) }],
  }));
}

/**
 * Open Capacités > Agents where an agent of the pack is edited: the Autopilot's
 * section for a role, the user's own agent card for one of theirs.
 */
function openAgentsScreen(agentId = null, agentRef = null) {
  document.querySelector('.nav-tab[data-tab="agents"]')?.click();
  setTimeout(() => document.dispatchEvent(new CustomEvent('ct-open-autopilot-agent', { detail: { agentId, agentRef } })), 50);
}

/**
 * Add an agent: a template not in the pack yet, or one of the user's own
 * agents (Capacités > Agents), picked by name. The pack keeps the reference;
 * its instructions and model are read from its file each time it proposes.
 */
async function openAddModal(projectId) {
  const { createModal, showModal, closeModal } = require('./Modal');
  const store = autopilotState.get().store;
  if (!store) return;
  const inPack = new Set((projectId ? A.packFor(store, projectId) : store.defaults.agents).map((a) => a.id));
  const refsInPack = new Set((projectId ? A.packFor(store, projectId) : store.defaults.agents).map((a) => a.agentRef).filter(Boolean));
  const templates = Object.keys(A.TEMPLATES).filter((id) => !inPack.has(id));
  let own = [];
  try { own = (await require('../../services/AgentService').loadAgents()) || []; } catch (e) { /* none readable */ }
  own = own.filter((a) => A.AGENT_REF.test(a.id) && !refsInPack.has(a.id));
  const kindBoxes = A.PROMPT_KINDS.map((k) => `<label class="autopilot-kind"><input type="checkbox" value="${k}" checked> ${escapeHtml(t(`autopilot.kind.${k}`))}</label>`).join('');
  const modal = createModal({
    id: 'autopilot-add-modal',
    title: t('autopilot.addTitle'),
    size: 'medium',
    content: `
      ${templates.length ? `<div class="autopilot-templates">
        <div class="autopilot-section-label">${escapeHtml(t('autopilot.templates'))}</div>
        ${templates.map((id) => `<button type="button" class="autopilot-template" data-template="${id}">
          <strong>${escapeHtml(t(`autopilot.template.${id}.name`))}</strong>
          <span>${escapeHtml(t(`autopilot.template.${id}.description`))}</span>
        </button>`).join('')}
      </div>` : ''}
      <div class="autopilot-custom">
        <div class="autopilot-section-label">${escapeHtml(t('autopilot.custom'))}</div>
        ${own.length
          ? `<div class="autopilot-own-list" role="radiogroup">${own.map((a, i) => `<label class="autopilot-own">
              <input type="radio" name="autopilot-own" value="${escapeHtml(a.id)}"${i === 0 ? ' checked' : ''}>
              <span><strong>${escapeHtml(a.name || a.id)}</strong><span>${escapeHtml(a.description || '')}</span></span>
              <span class="autopilot-own-model">${escapeHtml(a.model || '')}</span>
            </label>`).join('')}</div>
            <div class="autopilot-kinds">${escapeHtml(t('autopilot.customKinds'))} ${kindBoxes}</div>`
          : `<p class="autopilot-own-none">${escapeHtml(t('autopilot.customNone'))}</p>`}
        <button type="button" class="btn-secondary btn-sm autopilot-create-agent">${escapeHtml(t('autopilot.createAgent'))}</button>
        <div class="autopilot-custom-error" hidden></div>
      </div>`,
    buttons: [
      { label: t('common.cancel'), action: 'cancel', onClick: (m) => closeModal(m) },
      {
        label: t('autopilot.addCustom'),
        action: 'confirm',
        primary: true,
        onClick: async (m) => {
          const ref = m.querySelector('input[name="autopilot-own"]:checked')?.value || '';
          const picked = own.find((a) => a.id === ref);
          const agent = {
            agentRef: ref,
            name: picked?.name || ref,
            kinds: [...m.querySelectorAll('.autopilot-kinds input:checked')].map((i) => i.value),
          };
          const res = await api()?.addAgent({ projectId, agent });
          if (res?.success) { closeModal(m); return; }
          const err = m.querySelector('.autopilot-custom-error');
          err.textContent = t('autopilot.customInvalid');
          err.hidden = false;
        },
      },
    ],
  });
  modal.querySelector('.autopilot-create-agent')?.addEventListener('click', () => {
    closeModal(modal);
    document.querySelector('.nav-tab[data-tab="agents"]')?.click();
    setTimeout(() => document.getElementById('btn-new-agent')?.click(), 80);
  });
  if (!own.length) modal.querySelector('[data-action="confirm"]')?.setAttribute('disabled', '');
  modal.querySelectorAll('.autopilot-template').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await api()?.addAgent({ projectId, agent: { template: btn.dataset.template } });
      if (res?.success) closeModal(modal);
    });
  });
  showModal(modal);
}

module.exports = { mount, stripHtml, statsOf, autoEarned, todayHtml, openAddModal, openAgentsScreen };
