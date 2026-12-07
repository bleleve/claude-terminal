/**
 * The Autopilot on the dashboard (design/autopilot.md): a pack of agents and
 * what each has done.
 *
 * On the all-projects view it is the default pack, the one every project
 * starts from; on a project's dashboard, that project's pack, where an agent
 * of the default pack can be switched off for this project alone and agents
 * of its own added. Each agent has its switch, its mode (ASK this stage) and
 * how many of its proposals the user took as they were. End shift is one
 * switch for every pack: while it is off, no agent proposes anything.
 *
 * Everything is main's (AutopilotService): this draws the autopilot state
 * and sends the user's changes back.
 */

'use strict';

const { t } = require('../../i18n');
const { escapeHtml } = require('../../utils');
const { autopilotState } = require('../../state/autopilot.state');
const A = require('../../../shared/autopilot');
const { companionSvg } = require('./companion');

const api = () => window.electron_api?.autopilot;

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

function agentHtml(agent, store, projectId, proposals) {
  const stats = statsOf(store, projectId, agent.id);
  const plate = plateOf(proposals, projectId, agent.id);
  const state = !store.onShift || !agent.enabled ? 'asleep' : plate.thinking ? 'thinking' : 'awake';
  const meta = stats.proposed
    ? t('autopilot.stats', { right: stats.acceptedUnchanged, proposed: stats.proposed })
    : t('autopilot.statsNone');
  const kinds = agent.kinds.map((k) => t(`autopilot.kind.${k}`)).join(' · ');
  const removable = projectId ? agent.scope === 'project' : !agent.template;
  return `<div class="autopilot-agent${agent.enabled ? '' : ' off'}" data-agent-id="${escapeHtml(agent.id)}" data-state="${state}" title="${escapeHtml(agentDescription(agent))}">
    <div class="autopilot-avatar">
      ${companionSvg({ template: agent.template, id: agent.id, state, size: 44 })}
      ${plate.ready ? `<span class="autopilot-badge" title="${escapeHtml(t('autopilot.readyCount', { count: plate.ready }))}">${plate.ready}</span>` : ''}
    </div>
    <div class="autopilot-agent-body">
    <div class="autopilot-agent-top">
      <span class="autopilot-agent-name">${escapeHtml(agentName(agent))}</span>
      <label class="autopilot-switch" title="${escapeHtml(t(agent.enabled ? 'autopilot.turnOff' : 'autopilot.turnOn'))}">
        <input type="checkbox" class="autopilot-toggle" ${agent.enabled ? 'checked' : ''} aria-label="${escapeHtml(agentName(agent))}">
        <span class="autopilot-switch-track"></span>
      </label>
    </div>
    <div class="autopilot-agent-meta">
      <span class="autopilot-mode">${escapeHtml(t(`autopilot.mode.${agent.mode}`))}</span>
      <span>${escapeHtml(kinds)}</span>
    </div>
    <div class="autopilot-agent-stats">${escapeHtml(state === 'asleep' ? t('autopilot.asleep') : plate.thinking ? t('autopilot.thinking') : meta)}</div>
    </div>
    ${removable ? `<button type="button" class="autopilot-remove" title="${escapeHtml(t('autopilot.remove'))}" aria-label="${escapeHtml(t('autopilot.remove'))}">×</button>` : ''}
  </div>`;
}

function stripHtml(store, projectId, proposals = {}) {
  const pack = projectId ? A.packFor(store, projectId) : store.defaults.agents.map((a) => ({ ...a, scope: 'default' }));
  const onDuty = pack.filter((a) => a.enabled).length;
  const scope = projectId ? t('autopilot.scopeProject') : t('autopilot.scopeDefault');
  return `
    <div class="autopilot-head">
      <h3>${escapeHtml(t('autopilot.title'))}</h3>
      <span class="dash-muted">${escapeHtml(scope)} · ${escapeHtml(store.onShift ? t('autopilot.onDuty', { count: onDuty }) : t('autopilot.offShift'))}</span>
      <button type="button" class="autopilot-shift${store.onShift ? '' : ' ended'}">${escapeHtml(t(store.onShift ? 'autopilot.endShift' : 'autopilot.startShift'))}</button>
    </div>
    ${store.onShift ? '' : `<div class="autopilot-off">${escapeHtml(t('autopilot.offShiftBanner'))}</div>`}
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
    if (e.target.closest('.autopilot-shift')) {
      api()?.setShift(!autopilotState.get().store?.onShift);
    } else if (e.target.closest('.autopilot-add')) {
      openAddModal(projectId);
    } else if (agentEl && e.target.closest('.autopilot-remove')) {
      api()?.removeAgent({ projectId, agentId: agentEl.dataset.agentId });
    }
  };
  const onChange = (e) => {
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

/** Add an agent: a template not in the pack yet, or one of the user's own. */
function openAddModal(projectId) {
  const { createModal, showModal, closeModal } = require('./Modal');
  const store = autopilotState.get().store;
  if (!store) return;
  const inPack = new Set((projectId ? A.packFor(store, projectId) : store.defaults.agents).map((a) => a.id));
  const templates = Object.keys(A.TEMPLATES).filter((id) => !inPack.has(id));
  const kindBoxes = A.KINDS.map((k) => `<label class="autopilot-kind"><input type="checkbox" value="${k}" checked> ${escapeHtml(t(`autopilot.kind.${k}`))}</label>`).join('');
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
        <input type="text" class="input autopilot-custom-name" maxlength="60" placeholder="${escapeHtml(t('autopilot.customName'))}">
        <textarea class="input autopilot-custom-instructions" rows="5" maxlength="4000" placeholder="${escapeHtml(t('autopilot.customInstructions'))}"></textarea>
        <div class="autopilot-kinds">${escapeHtml(t('autopilot.customKinds'))} ${kindBoxes}</div>
        <div class="autopilot-custom-error" hidden></div>
      </div>`,
    buttons: [
      { label: t('common.cancel'), action: 'cancel', onClick: (m) => closeModal(m) },
      {
        label: t('autopilot.addCustom'),
        action: 'confirm',
        primary: true,
        onClick: async (m) => {
          const agent = {
            name: m.querySelector('.autopilot-custom-name').value,
            instructions: m.querySelector('.autopilot-custom-instructions').value,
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
  modal.querySelectorAll('.autopilot-template').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const res = await api()?.addAgent({ projectId, agent: { template: btn.dataset.template } });
      if (res?.success) closeModal(modal);
    });
  });
  showModal(modal);
}

module.exports = { mount, stripHtml, statsOf, openAddModal };
