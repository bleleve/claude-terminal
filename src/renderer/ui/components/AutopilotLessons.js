/**
 * What an Autopilot agent has learnt (design/autopilot.md, "Lessons learned"):
 * rules the user writes, usually right after turning a proposal down, that
 * the agent follows from then on. It is how an agent gets better without
 * code.
 *
 * A rule is kept for one project, or for every project, and its words say
 * which questions and plans it is about: only those go to the model, the
 * others keep the session's recommendation for free. A rule may also leave
 * what it is about to the user, with no model asked at all.
 *
 * Three ways in: "Teach a rule" on the toast a dismissed proposal leaves; the
 * rules list on the agent's card on the dashboard, which also removes them;
 * and "Learn from my corrections", where the agent reads the questions the
 * user answered otherwise and suggests rules to keep, edit or drop (offered
 * by a toast every few corrections). Main keeps them
 * (AutopilotService.addLesson / removeLesson / suggestLessons).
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

function scopeHtml(projectId, every = false) {
  return projectId
    ? `<label class="autopilot-lesson-scope"><input type="checkbox" class="autopilot-lesson-every"${every ? ' checked' : ''}> ${escapeHtml(t('autopilot.lessons.everyProject'))}</label>`
    : `<div class="autopilot-lesson-scope dash-muted">${escapeHtml(t('autopilot.lessons.forEveryProject'))}</div>`;
}

/** A rule to write or to review: what it says, its words, whether it leaves questions to the user, where it holds. */
function ruleFormHtml(projectId, { text = '', words = [], handoff = false, every = false, rows = 3, hint = true } = {}) {
  return `
    <textarea class="input autopilot-lesson-text" rows="${rows}" maxlength="${A.LESSON_MAX}" placeholder="${escapeHtml(t('autopilot.lessons.placeholder'))}">${escapeHtml(text)}</textarea>
    <label class="autopilot-lesson-field">
      <span>${escapeHtml(t('autopilot.lessons.words'))}</span>
      <input type="text" class="input autopilot-lesson-words" value="${escapeHtml(words.join(', '))}" placeholder="${escapeHtml(t('autopilot.lessons.wordsPlaceholder'))}">
    </label>
    ${hint ? `<div class="autopilot-lesson-hint dash-muted">${escapeHtml(t('autopilot.lessons.wordsHint'))}</div>` : ''}
    <label class="autopilot-lesson-scope"><input type="checkbox" class="autopilot-lesson-handoff"${handoff ? ' checked' : ''}> ${escapeHtml(t('autopilot.lessons.handoff'))}</label>
    ${scopeHtml(projectId, every)}`;
}

/** A rule as a form holds it, or null when it says nothing. */
function ruleFrom(el, projectId) {
  const text = el.querySelector('.autopilot-lesson-text')?.value.trim() || '';
  if (!text) return null;
  const words = A.normalizeWords(el.querySelector('.autopilot-lesson-words')?.value || '');
  const every = !projectId || !!el.querySelector('.autopilot-lesson-every')?.checked;
  // Leaving every question to the user would be switching the agent off: it needs words.
  const handoff = !!el.querySelector('.autopilot-lesson-handoff')?.checked && words.length > 0;
  return { projectId: every ? null : projectId, text, words, handoff };
}

/** Read the form and save the rule; false when there is nothing to save. */
async function saveFrom(m, { projectId, agentId }) {
  const rule = ruleFrom(m, projectId);
  if (!rule) return false;
  const res = await api()?.addLesson({ ...rule, agentId });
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
      ${ruleFormHtml(projectId)}`,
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
      <span class="autopilot-lesson-main">
        <span class="autopilot-lesson-body">${escapeHtml(r.text)}</span>
        <span class="autopilot-lesson-reach">${r.handoff ? `<span class="autopilot-lesson-handoff-tag">${escapeHtml(t('autopilot.lessons.handoffTag'))}</span>` : ''}${r.words?.length
          ? r.words.map((w) => `<span class="autopilot-lesson-word">${escapeHtml(w)}</span>`).join('')
          : `<span class="autopilot-lesson-everything" title="${escapeHtml(t('autopilot.lessons.everythingTitle'))}">${escapeHtml(t('autopilot.lessons.everything'))}</span>`}</span>
      </span>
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
      <div class="autopilot-learn-host"></div>
      <div class="autopilot-lessons-host"></div>
      <div class="autopilot-section-label">${escapeHtml(t('autopilot.lessons.addRule'))}</div>
      ${ruleFormHtml(projectId, { rows: 2 })}`,
    buttons: [
      { label: t('common.close'), action: 'cancel', onClick: (m) => closeModal(m) },
      {
        label: t('autopilot.lessons.save'),
        action: 'confirm',
        primary: true,
        onClick: async (m) => {
          if (!(await saveFrom(m, { projectId, agentId }))) return;
          m.querySelector('.autopilot-lesson-text').value = '';
          m.querySelector('.autopilot-lesson-words').value = '';
          m.querySelector('.autopilot-lesson-handoff').checked = false;
        },
      },
    ],
  });
  const host = modal.querySelector('.autopilot-lessons-host');
  const learnHost = modal.querySelector('.autopilot-learn-host');
  const draw = () => {
    if (!modal.isConnected) { unsubscribe(); return; }
    const store = autopilotState.get().store;
    host.innerHTML = rulesListHtml(store, projectId, agentId);
    const count = Math.min(A.correctionsFor(store, projectId, agentId).length, A.LEARN_READS);
    learnHost.innerHTML = count
      ? `<button type="button" class="autopilot-btn autopilot-learn" title="${escapeHtml(t('autopilot.lessons.learnTitle'))}">${escapeHtml(t('autopilot.lessons.learn', { count }))}</button>`
      : '';
  };
  host.addEventListener('click', (e) => {
    const li = e.target.closest('.autopilot-lesson-remove')?.closest('.autopilot-lesson');
    if (!li) return;
    api()?.removeLesson({ projectId: li.dataset.projectId || null, agentId, lessonId: li.dataset.lessonId });
  });
  learnHost.addEventListener('click', (e) => {
    if (e.target.closest('.autopilot-learn')) openLearnModal({ projectId, agentId, label });
  });
  const unsubscribe = autopilotState.subscribe(draw);
  showModal(modal);
  draw();
  return modal;
}

/** A suggested rule, ticked, to keep as it is, edit or untick. */
function suggestionHtml(rule, i, projectId) {
  return `<li class="autopilot-learnt" data-index="${i}">
    <label class="autopilot-learnt-keep"><input type="checkbox" class="autopilot-learnt-pick" checked> ${escapeHtml(t('autopilot.lessons.keep'))}</label>
    ${ruleFormHtml(projectId, { text: rule.text, words: rule.words, handoff: rule.handoff, every: rule.everyProject, rows: 2, hint: false })}
    ${rule.why ? `<div class="autopilot-lesson-hint dash-muted">${escapeHtml(rule.why)}</div>` : ''}
  </li>`;
}

/**
 * The agent reads the questions the user answered otherwise than it proposed
 * (in a project, or in every project from the default pack) and suggests a
 * few rules. Nothing is kept until the user says which.
 * @param {{ projectId: string|null, agentId: string, label: string }} p
 */
function openLearnModal({ projectId = null, agentId, label }) {
  const { createModal, showModal, closeModal } = require('./Modal');
  const count = Math.min(A.correctionsFor(autopilotState.get().store, projectId, agentId).length, A.LEARN_READS);
  const modal = createModal({
    id: 'autopilot-learn-modal',
    title: t('autopilot.lessons.learnModalTitle', { agent: label }),
    size: 'medium',
    content: `<div class="autopilot-learn-body"><div class="autopilot-lesson-context">${escapeHtml(t('autopilot.lessons.learnReading', { agent: label, count }))}</div></div>`,
    buttons: [
      { label: t('common.close'), action: 'cancel', onClick: (m) => closeModal(m) },
      {
        label: t('autopilot.lessons.learnAdd'),
        action: 'confirm',
        primary: true,
        onClick: async (m) => {
          const picked = [...m.querySelectorAll('.autopilot-learnt')].filter((li) => li.querySelector('.autopilot-learnt-pick')?.checked);
          const rules = picked.map((li) => ruleFrom(li, projectId)).filter(Boolean);
          for (const rule of rules) await api()?.addLesson({ ...rule, agentId });
          closeModal(m);
        },
      },
    ],
  });
  const body = modal.querySelector('.autopilot-learn-body');
  const add = modal.querySelector('[data-action="confirm"]');
  if (add) add.disabled = true;
  showModal(modal);
  Promise.resolve(api()?.suggestLessons({ projectId, agentId })).then((res) => {
    if (!modal.isConnected) return;
    if (!res?.success) {
      body.innerHTML = `<div class="autopilot-lesson-context">${escapeHtml(t('autopilot.lessons.learnFailed', { error: res?.error || '' }))}</div>`;
      return;
    }
    if (!res.rules?.length) {
      body.innerHTML = `<div class="autopilot-lesson-context">${escapeHtml(t('autopilot.lessons.learnNone', { count: res.read || count }))}</div>`;
      return;
    }
    // Said once for every suggestion: what their words do.
    body.innerHTML = `<div class="autopilot-lesson-context">${escapeHtml(t('autopilot.lessons.learnFound', { count: res.read || count }))}</div>
      <div class="autopilot-lesson-hint dash-muted">${escapeHtml(t('autopilot.lessons.wordsHint'))}</div>
      <ul class="autopilot-learnts">${res.rules.map((r, i) => suggestionHtml(r, i, projectId)).join('')}</ul>`;
    if (add) add.disabled = false;
  }).catch((e) => {
    if (modal.isConnected) body.innerHTML = `<div class="autopilot-lesson-context">${escapeHtml(t('autopilot.lessons.learnFailed', { error: e?.message || '' }))}</div>`;
  });
  return modal;
}

/** Main counted enough new corrections in a project: offer to learn from them. */
function offerLearning({ projectId, agentId, template, agentName, count } = {}) {
  if (!projectId || !agentId) return;
  const label = agentName || (template ? t(`autopilot.template.${template}.name`) : t('autopilot.agent'));
  require('./Toast').showToast({
    type: 'info',
    message: t('autopilot.lessons.learnOffer', { agent: label, count }),
    action: t('autopilot.lessons.learnAction'),
    onAction: () => openLearnModal({ projectId, agentId, label }),
  });
}

let _wired = false;
/** Listen for main's offers to learn (`autopilot-learn`). Once. */
function wireLearnOffers() {
  if (_wired) return;
  _wired = true;
  api()?.onLearn?.(offerLearning);
}

module.exports = { rulesOf, openTeachModal, openRulesModal, openLearnModal, offerLearning, wireLearnOffers };
