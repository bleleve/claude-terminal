/**
 * What an Autopilot agent has learnt (design/autopilot.md, "Lessons learned"):
 * rules the user writes, usually right after turning a proposal down, that
 * the agent follows from then on. It is how an agent gets better without
 * code.
 *
 * A rule is kept for one project, or for every project. Two ways in: "Teach
 * a rule" on the toast a dismissed proposal leaves, and the rules list on the
 * agent's card on the dashboard, which also removes them. Main keeps them
 * (AutopilotService.addLesson / removeLesson).
 */

'use strict';

const { t } = require('../../i18n');
const { escapeHtml } = require('../../utils');
const { autopilotState } = require('../../state/autopilot.state');
const A = require('../../../shared/autopilot');

const api = () => window.electron_api?.autopilot;

function projectName(projectId) {
  try {
    return require('../../state/projects.state').getProject(projectId)?.name || projectId;
  } catch (e) {
    return projectId;
  }
}

/**
 * The rules an agent has where it is looked at: a project's own and those for
 * every project; on the default pack (no project), every one of them.
 */
function rulesOf(store, projectId, agentId) {
  const out = [];
  for (const [key, list] of Object.entries(store?.lessons || {})) {
    const cut = key.lastIndexOf(':');
    const scope = key.slice(0, cut);
    if (key.slice(cut + 1) !== agentId) continue;
    if (projectId && scope !== projectId && scope !== A.EVERY_PROJECT) continue;
    for (const l of list) out.push({ ...l, projectId: scope === A.EVERY_PROJECT ? null : scope });
  }
  return out.sort((a, b) => a.at - b.at);
}

function scopeHtml(projectId) {
  return projectId
    ? `<label class="autopilot-lesson-scope"><input type="checkbox" class="autopilot-lesson-every"> ${escapeHtml(t('autopilot.lessons.everyProject'))}</label>`
    : `<div class="autopilot-lesson-scope dash-muted">${escapeHtml(t('autopilot.lessons.forEveryProject'))}</div>`;
}

/** Read the form and save the rule; false when there is nothing to save. */
async function saveFrom(m, { projectId, agentId }) {
  const text = m.querySelector('.autopilot-lesson-text').value.trim();
  if (!text) return false;
  const every = !projectId || m.querySelector('.autopilot-lesson-every')?.checked;
  const res = await api()?.addLesson({ projectId: every ? null : projectId, agentId, text });
  return !!res?.success;
}

/**
 * Teach an agent a rule after a proposal the user did not want.
 * @param {{ projectId: string, agentId: string, label: string, summary?: string }} p
 */
function openTeachModal({ projectId, agentId, label, summary = '' }) {
  const { createModal, showModal, closeModal } = require('./Modal');
  const modal = createModal({
    id: 'autopilot-teach-modal',
    title: t('autopilot.lessons.teachTitle', { agent: label }),
    size: 'medium',
    content: `
      ${summary ? `<div class="autopilot-lesson-context">${escapeHtml(t('autopilot.lessons.itSuggested', { summary }))}</div>` : ''}
      <textarea class="input autopilot-lesson-text" rows="3" maxlength="${A.LESSON_MAX}" placeholder="${escapeHtml(t('autopilot.lessons.placeholder'))}"></textarea>
      ${scopeHtml(projectId)}`,
    buttons: [
      { label: t('common.cancel'), action: 'cancel', onClick: (m) => closeModal(m) },
      {
        label: t('autopilot.lessons.save'),
        action: 'confirm',
        primary: true,
        onClick: async (m) => { if (await saveFrom(m, { projectId, agentId })) closeModal(m); },
      },
    ],
  });
  showModal(modal);
  modal.querySelector('.autopilot-lesson-text')?.focus();
  return modal;
}

function rulesListHtml(store, projectId, agentId) {
  const rules = rulesOf(store, projectId, agentId);
  if (!rules.length) return `<div class="autopilot-lessons-empty dash-muted">${escapeHtml(t('autopilot.lessons.empty'))}</div>`;
  return `<ul class="autopilot-lessons">${rules.map((r) => `
    <li class="autopilot-lesson" data-lesson-id="${escapeHtml(r.id)}" data-project-id="${escapeHtml(r.projectId || '')}">
      <span class="autopilot-lesson-body">${escapeHtml(r.text)}</span>
      <span class="autopilot-lesson-where">${escapeHtml(r.projectId ? projectName(r.projectId) : t('autopilot.lessons.everyProjectShort'))}</span>
      <button type="button" class="autopilot-lesson-remove" title="${escapeHtml(t('autopilot.lessons.remove'))}" aria-label="${escapeHtml(t('autopilot.lessons.remove'))}">×</button>
    </li>`).join('')}</ul>`;
}

/** An agent's rules, from its card on the dashboard: read, remove, add. */
function openRulesModal({ projectId = null, agentId, label }) {
  const { createModal, showModal, closeModal } = require('./Modal');
  const modal = createModal({
    id: 'autopilot-rules-modal',
    title: t('autopilot.lessons.rulesTitle', { agent: label }),
    size: 'medium',
    content: `
      <div class="autopilot-lessons-host"></div>
      <div class="autopilot-section-label">${escapeHtml(t('autopilot.lessons.addRule'))}</div>
      <textarea class="input autopilot-lesson-text" rows="2" maxlength="${A.LESSON_MAX}" placeholder="${escapeHtml(t('autopilot.lessons.placeholder'))}"></textarea>
      ${scopeHtml(projectId)}`,
    buttons: [
      { label: t('common.close'), action: 'cancel', onClick: (m) => closeModal(m) },
      {
        label: t('autopilot.lessons.save'),
        action: 'confirm',
        primary: true,
        onClick: async (m) => {
          if (await saveFrom(m, { projectId, agentId })) m.querySelector('.autopilot-lesson-text').value = '';
        },
      },
    ],
  });
  const host = modal.querySelector('.autopilot-lessons-host');
  const draw = () => {
    if (!modal.isConnected) { unsubscribe(); return; }
    host.innerHTML = rulesListHtml(autopilotState.get().store, projectId, agentId);
  };
  host.addEventListener('click', (e) => {
    const li = e.target.closest('.autopilot-lesson-remove')?.closest('.autopilot-lesson');
    if (!li) return;
    api()?.removeLesson({ projectId: li.dataset.projectId || null, agentId, lessonId: li.dataset.lessonId });
  });
  const unsubscribe = autopilotState.subscribe(draw);
  showModal(modal);
  draw();
  return modal;
}

module.exports = { rulesOf, openTeachModal, openRulesModal };
