/**
 * The Autopilot's decision journal: one dossier per decision an agent took,
 * on the Cockpit (every project) and in a session's side panel (that session,
 * or its topic).
 *
 * "Navigating the agents' decisions is hard" was the complaint. The journal
 * was forty lines of a week capped at 400 for every project, three lines per
 * decision with nothing tying them, the Mechanic's "waits" repeated, and no
 * reason: why an agent answered what it answered was nowhere. Each row here
 * is a decision (shared/autopilot-journal.js decisionsOf), folded to one line
 * that says who, about what, how it ended and when; unfolded, what was asked,
 * what the agent proposed and why, the rules it was given, what held it, what
 * the user answered instead, and its events in order.
 *
 * A decision the agent applied that reached a conversation can be redirected
 * from its dossier: the user writes what they wanted instead, and the session
 * (or its pilot) gets it under a quote of the decision
 * (services/AutopilotRedirect.js). The dossier then says so.
 *
 * Filters stack: period, agent, outcome, kind, project (on the Cockpit), a
 * topic or a session (from a row's breadcrumb), and words, found anywhere in
 * the dossier. They are kept per place for the window's life, so leaving the
 * Cockpit and coming back finds them as they were.
 *
 * Read from state/autopilotJournal.state.js; main (services/AutopilotJournal.js)
 * is the only writer.
 */

'use strict';

const { t } = require('../../i18n');
const { escapeHtml } = require('../../utils');
const A = require('../../../shared/autopilot');
const J = require('../../../shared/autopilot-journal');
const { autopilotJournalState, decisions: allDecisions, tabIdsOfSession, openTabOf } = require('../../state/autopilotJournal.state');
const { companionSvg } = require('./companion');
const { agentLabel, proposalSummary, heldText } = require('./chat/autopilotSuggestion');
const Redirect = require('../../services/AutopilotRedirect');
const Timeline = require('../../../shared/session-timeline');

const PAGE = 50;
const DAY_MS = 24 * 60 * 60 * 1000;
const STATUS_ORDER = ['pending', 'waiting', 'corrected', 'rejected', 'redirected', 'accepted', 'auto', 'notified', 'none', 'expired'];
const AGENT_ORDER = ['navigator', 'mechanic', 'ground-crew'];
/** The Timeline's kinds, in the order its filters list them. */
const TIMELINE_KINDS = ['question', 'plan', 'action', 'permission', 'report', 'pr', 'landed', 'stalled'];

/** Filters per place (`cockpit`, `session`), for the window's life. */
const _filters = new Map();

function emptyFilters() {
  return { days: 7, agents: [], statuses: [], kinds: [], deciders: [], projectIds: [], topicIds: [], tabIds: [], query: '' };
}

/** A session's Timeline starts on everything it holds, whatever its age. */
function timelineFilters() {
  return { ...emptyFilters(), days: null };
}

/** When, as the user reads it: the time today, else the day and the time. */
function when(at, now = Date.now()) {
  const d = new Date(at);
  const today = new Date(now).toDateString() === d.toDateString();
  return today
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The heading of a day in the list. */
function dayLabel(at, now = Date.now()) {
  const day = new Date(at).toDateString();
  if (day === new Date(now).toDateString()) return t('autopilot.journal.day.today');
  if (day === new Date(now - DAY_MS).toDateString()) return t('autopilot.journal.day.yesterday');
  return new Date(at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

/** What an event says the agent made of it, in a few words (the old journal's line, still used by the session's popover). */
function whatText(e) {
  if (e.event === 'waiting') {
    const code = e.proposal?.code;
    const act = code ? t(`autopilot.mechanic.${code}`, { check: e.proposal?.check || 'CI', base: e.proposal?.base || 'main' }) : '';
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

/** The open tab a dossier is about (after a restart, the one holding its conversation): its terminal id and name. */
function openTabFor(tabId) {
  const found = openTabOf(tabId);
  return found ? { id: found.id, name: found.data?.name || '' } : null;
}

function projectName(projectId) {
  try {
    const p = require('../../state/projects.state').projectsState.get().projects.find((x) => x.id === projectId);
    return p?.name || null;
  } catch (e) {
    return null;
  }
}

function agentKey(d) {
  return d.template || d.agentId;
}

function agentName(d) {
  return agentLabel({ template: d.template, agentName: d.agentName });
}

// ── Filters ──────────────────────────────────────────────────────────────────

function chip(group, value, label, { active, count = null, title = '' } = {}) {
  return `<button type="button" class="ap-jf-chip${active ? ' active' : ''}" data-group="${escapeHtml(group)}" data-value="${escapeHtml(String(value))}" aria-pressed="${active ? 'true' : 'false'}"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(label)}${count != null ? `<span class="ap-jf-count">${count}</span>` : ''}</button>`;
}

/** The Timeline's chips: what kind of moment, and who decided. */
function timelineFiltersHtml(list, f) {
  const counts = (facet, valueOf) => {
    const rest = { ...f, [facet]: [] };
    const out = new Map();
    for (const d of Timeline.filterTimeline(list, rest)) {
      const v = valueOf(d);
      if (v != null) out.set(v, (out.get(v) || 0) + 1);
    }
    return out;
  };
  const kinds = counts('kinds', (d) => d.kind);
  const deciders = counts('deciders', (d) => d.decider);
  const groups = [];
  const kindKeys = TIMELINE_KINDS.filter((k) => kinds.has(k) || f.kinds.includes(k));
  if (kindKeys.length) groups.push(`<div class="ap-jf-group">${kindKeys.map((k) => chip('kinds', k, t(`autopilot.kind.${k}`), { active: f.kinds.includes(k), count: kinds.get(k) || 0 })).join('')}</div>`);
  const deciderKeys = Timeline.DECIDERS.filter((k) => deciders.has(k) || f.deciders.includes(k));
  if (deciderKeys.length) groups.push(`<div class="ap-jf-group">${deciderKeys.map((k) => chip('deciders', k, t(`autopilot.timeline.decider.${k}`), { active: f.deciders.includes(k), count: deciders.get(k) || 0 })).join('')}</div>`);
  return groups.join('');
}

/** The chips of the filters, each with what it would keep, the others applied. */
function filtersHtml(list, f, { scope }) {
  if (scope === 'session') return timelineFiltersHtml(list, f);
  const counts = (facet, valueOf) => J.facetCounts(list, f, facet, valueOf);
  const agents = counts('agents', agentKey);
  const agentNames = new Map(list.map((d) => [agentKey(d), agentName(d)]));
  const agentKeys = [...new Set([...AGENT_ORDER.filter((k) => agents.has(k)), ...agents.keys(), ...f.agents])];
  const statuses = counts('statuses', (d) => d.status);
  const kinds = counts('kinds', (d) => d.kind);
  const groups = [];
  groups.push(`<div class="ap-jf-group" data-label="${escapeHtml(t('autopilot.journal.filter.period'))}">${J.PERIODS.map((days) => chip('days', days, t(`autopilot.journal.period.${days}`), { active: f.days === days })).join('')}</div>`);
  if (agentKeys.length) {
    groups.push(`<div class="ap-jf-group">${agentKeys.map((k) => chip('agents', k, agentNames.get(k) || k, { active: f.agents.includes(k), count: agents.get(k) || 0 })).join('')}</div>`);
  }
  const statusKeys = STATUS_ORDER.filter((s) => statuses.has(s) || f.statuses.includes(s));
  if (statusKeys.length) {
    groups.push(`<div class="ap-jf-group">${statusKeys.map((s) => chip('statuses', s, t(`autopilot.journal.status.${s}`), { active: f.statuses.includes(s), count: statuses.get(s) || 0 })).join('')}</div>`);
  }
  const kindKeys = A.KINDS.filter((k) => kinds.has(k) || f.kinds.includes(k));
  if (kindKeys.length > 1 || f.kinds.length) {
    groups.push(`<div class="ap-jf-group">${kindKeys.map((k) => chip('kinds', k, t(`autopilot.kind.${k}`), { active: f.kinds.includes(k), count: kinds.get(k) || 0 })).join('')}</div>`);
  }
  if (scope === 'cockpit') {
    const projects = counts('projectIds', (d) => d.projectId);
    const ids = [...new Set([...projects.keys(), ...f.projectIds])];
    if (ids.length > 1 || f.projectIds.length) {
      groups.push(`<div class="ap-jf-group">${ids.map((id) => chip('projectIds', id, projectName(id) || id, { active: f.projectIds.includes(id), count: projects.get(id) || 0 })).join('')}</div>`);
    }
  }
  // A topic or a session picked from a row: said, and removable.
  const picked = [];
  for (const id of f.topicIds) {
    const name = list.find((d) => d.topic?.id === id)?.topic?.name || id;
    picked.push(`<button type="button" class="ap-jf-scope" data-group="topicIds" data-value="${escapeHtml(id)}" title="${escapeHtml(t('autopilot.journal.scope.remove'))}">${escapeHtml(t('autopilot.journal.scope.topic', { name }))}<span aria-hidden="true">×</span></button>`);
  }
  if (scope === 'cockpit') {
    for (const id of f.tabIds) {
      const name = list.find((d) => d.tabId === id)?.session || id;
      picked.push(`<button type="button" class="ap-jf-scope" data-group="tabIds" data-value="${escapeHtml(id)}" title="${escapeHtml(t('autopilot.journal.scope.remove'))}">${escapeHtml(t('autopilot.journal.scope.session', { name }))}<span aria-hidden="true">×</span></button>`);
    }
  }
  if (picked.length) groups.push(`<div class="ap-jf-group">${picked.join('')}</div>`);
  return groups.join('');
}

function isFiltered(f, base) {
  return f.agents.length || f.statuses.length || f.kinds.length || f.deciders.length || f.query.trim()
    || f.projectIds.length !== base.projectIds.length || f.topicIds.length || (base.tabIds ? f.tabIds.length !== base.tabIds.length : f.tabIds.length)
    || f.days !== base.days;
}

// ── A dossier ────────────────────────────────────────────────────────────────

/** The status badge's words, with who answered when it says so. */
function statusText(d) {
  const base = t(`autopilot.journal.status.${d.status}`);
  if (d.status === 'accepted' && d.by) return `${base} · ${t(`autopilot.journal.by.${d.by}`)}`;
  return base;
}

/** project › topic › session, each a filter on a click. */
function crumbsHtml(d, { scope }) {
  const parts = [];
  if (scope === 'cockpit') {
    const name = projectName(d.projectId);
    if (name) parts.push(`<button type="button" class="ap-jd-crumb" data-group="projectIds" data-value="${escapeHtml(d.projectId)}">${escapeHtml(name)}</button>`);
  }
  if (d.topic) parts.push(`<button type="button" class="ap-jd-crumb" data-group="topicIds" data-value="${escapeHtml(d.topic.id)}">${escapeHtml(d.topic.name)}</button>`);
  if (d.session && scope === 'cockpit') {
    const open = openTabFor(d.tabId);
    parts.push(d.tabId
      ? `<button type="button" class="ap-jd-crumb" data-group="tabIds" data-value="${escapeHtml(d.tabId)}">${escapeHtml(d.session)}${open ? '' : `<span class="ap-jd-closed">${escapeHtml(t('autopilot.journal.closed'))}</span>`}</button>`
      : `<span class="ap-jd-crumb">${escapeHtml(d.session)}</span>`);
  }
  return parts.length ? `<span class="ap-jd-crumbs">${parts.join('<span class="ap-jd-sep" aria-hidden="true">›</span>')}</span>` : '';
}

/** How a Timeline moment ended, in a word: answered, approved, done, allowed... */
function outcomeText(d) {
  const item = d.item;
  if (d.kind === J.PERMISSION_KIND) {
    if (d.status === 'expired') return t('autopilot.journal.status.expired');
    return t(d.answer?.allowed ? 'autopilot.timeline.outcome.allowed' : 'autopilot.timeline.outcome.denied');
  }
  // The decider badge already says who answered: the status alone, without "on your confirm".
  if (!item) return d.agentId === J.USER_AGENT ? '' : t(`autopilot.journal.status.${d.status}`);
  if (!item.outcome) return t('autopilot.journal.status.pending');
  return t(`autopilot.timeline.outcome.${item.kind}.${item.outcome}`);
}

/** Who decided, as the Timeline's badge says it. */
function deciderText(d) {
  if (!d.decider) return '';
  if (d.decider === 'you') {
    // The agent proposed something else, or was set aside: the user went their own way.
    const against = d.agentId !== J.USER_AGENT && (d.status === 'corrected' || d.status === 'rejected');
    return t(against ? 'autopilot.timeline.decider.youAgainst' : 'autopilot.timeline.decider.you', { agent: agentName(d) });
  }
  if (d.decider === 'pending') return t('autopilot.timeline.decider.pending');
  return t(`autopilot.timeline.badge.${d.decider}`, { agent: agentName(d) });
}

/** The folded line: who, what about, how it ended, where, when. */
function headHtml(d, { scope, open, now }) {
  const subject = d.subject || (d.proposal ? proposalSummary({ proposal: d.proposal }) : '') || t(`autopilot.kind.${d.kind}`);
  const mine = d.agentId === J.USER_AGENT;
  const who = mine ? '<span class="ap-jd-you" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg></span>' : companionSvg({ template: d.template, id: d.agentId, state: d.status === 'waiting' ? 'asleep' : 'awake', size: 20 });
  if (scope === 'session') {
    const outcome = outcomeText(d);
    const decider = deciderText(d);
    return `<button type="button" class="ap-jd-head" aria-expanded="${open ? 'true' : 'false'}">
    <span class="ap-jd-who">${who}</span>
    <span class="ap-jd-main">
      <span class="ap-jd-line"><span class="ap-jd-kind">${escapeHtml(t(`autopilot.kind.${d.kind}`))}</span>${decider ? `<span class="ap-jd-decider" data-decider="${escapeHtml(d.decider)}">${escapeHtml(decider)}</span>` : ''}${outcome ? `<span class="ap-jd-status" data-status="${escapeHtml(d.item?.outcome || d.status)}">${escapeHtml(outcome)}</span>` : ''}</span>
      <span class="ap-jd-subject">${escapeHtml(subject)}</span>
    </span>
    <span class="ap-jd-side">
      <time class="ap-jd-when" datetime="${new Date(d.at).toISOString()}">${escapeHtml(when(d.at, now))}</time>
    </span>
  </button>`;
  }
  return `<button type="button" class="ap-jd-head" aria-expanded="${open ? 'true' : 'false'}">
    <span class="ap-jd-who">${who}</span>
    <span class="ap-jd-main">
      <span class="ap-jd-line"><b>${escapeHtml(agentName(d))}</b><span class="ap-jd-kind">${escapeHtml(t(`autopilot.kind.${d.kind}`))}</span><span class="ap-jd-status" data-status="${escapeHtml(d.status)}">${escapeHtml(statusText(d))}</span></span>
      <span class="ap-jd-subject">${escapeHtml(subject)}</span>
    </span>
    <span class="ap-jd-side">
      <time class="ap-jd-when" datetime="${new Date(d.at).toISOString()}">${escapeHtml(when(d.at, now))}</time>
    </span>
  </button>
  <div class="ap-jd-sub">${crumbsHtml(d, { scope })}</div>`;
}

function field(label, html, cls = '') {
  return `<div class="ap-jd-field${cls ? ` ${cls}` : ''}"><span class="ap-jd-label">${escapeHtml(label)}</span><div class="ap-jd-value">${html}</div></div>`;
}

/**
 * A question as the session asked it, every option shown and the ones picked
 * marked (several, for a multiple choice), with what the agent proposed when
 * one did. Read from the transcript (d.item) when the Timeline has it.
 */
function itemQuestionsHtml(d) {
  const proposed = d.proposal?.answers || {};
  const given = d.item?.answers || {};
  return d.item.questions.map((q) => {
    const answer = given[q.question];
    const { picked, other } = Timeline.pickedOptions(q, answer);
    const mine = proposed[q.question];
    // What the agent proposed is worth marking only where the user answered:
    // when it decided, the options picked are its own and the badge says so.
    const fromAgent = d.decider === 'you' && d.agentId !== J.USER_AGENT ? Timeline.pickedOptions(q, mine).picked : [];
    return `<div class="ap-jd-q">
      <div class="ap-jd-q-text">${q.header ? `<span class="ap-jd-q-header">${escapeHtml(q.header)}</span>` : ''}${escapeHtml(q.question)}${q.multiSelect ? `<span class="ap-jd-q-multi">${escapeHtml(t('autopilot.timeline.multi'))}</span>` : ''}</div>
      <ul class="ap-jd-q-choices">${q.options.map((o) => `<li class="${picked.includes(o.label) ? 'picked' : ''}${fromAgent.includes(o.label) ? ' proposed' : ''}"><span class="ap-jd-q-mark" aria-hidden="true">${picked.includes(o.label) ? (q.multiSelect ? '☑' : '◉') : (q.multiSelect ? '☐' : '○')}</span><span class="ap-jd-q-label">${escapeHtml(o.label)}</span>${o.description ? `<span class="ap-jd-q-desc">${escapeHtml(o.description)}</span>` : ''}${fromAgent.includes(o.label) ? `<span class="ap-jd-q-by">${escapeHtml(t('autopilot.timeline.proposedBy', { agent: agentName(d) }))}</span>` : ''}</li>`).join('')}</ul>
      ${other ? `<div class="ap-jd-q-answer given"><span>${escapeHtml(t('autopilot.timeline.freeAnswer'))}</span> ${escapeHtml(other)}</div>` : ''}
      ${answer == null && d.item.outcome ? `<div class="ap-jd-q-answer muted">${escapeHtml(t(`autopilot.timeline.outcome.question.${d.item.outcome}`))}</div>` : ''}
    </div>`;
  }).join('');
}

/** A question as asked, what the agent proposed, and what the user gave when it differs. */
function questionsHtml(d) {
  if (d.item?.questions?.length) return itemQuestionsHtml(d);
  const proposed = d.proposal?.answers || {};
  const given = d.answer?.answers || {};
  const asked = d.questions?.length ? d.questions : Object.keys(proposed).map((question) => ({ question, options: [] }));
  if (!asked.length) return '';
  return asked.map((q) => {
    const mine = proposed[q.question];
    const theirs = given[q.question];
    const differs = theirs != null && String(theirs).trim() !== String(mine || '').trim();
    return `<div class="ap-jd-q">
      <div class="ap-jd-q-text">${escapeHtml(q.question)}</div>
      ${q.options?.length ? `<div class="ap-jd-q-options">${q.options.map((o) => `<span class="ap-jd-opt${o === mine ? ' proposed' : ''}${differs && o === theirs ? ' given' : ''}">${escapeHtml(o)}</span>`).join('')}</div>` : ''}
      ${mine ? `<div class="ap-jd-q-answer"><span>${escapeHtml(t('autopilot.journal.dossier.proposed'))}</span> ${escapeHtml(mine)}</div>` : `<div class="ap-jd-q-answer muted">${escapeHtml(t('autopilot.journal.dossier.leftToYou'))}</div>`}
      ${differs ? `<div class="ap-jd-q-answer given"><span>${escapeHtml(t('autopilot.journal.dossier.yourAnswer'))}</span> ${escapeHtml(theirs)}</div>` : ''}
    </div>`;
  }).join('');
}

/** What the user did instead of the proposal, outside a question. */
function answerText(d) {
  const a = d.answer;
  if (!a) return '';
  if (a.decision) return t(`autopilot.proposal.report.${a.decision}`);
  if (a.allowed === true) return t('autopilot.journal.dossier.approved');
  if (a.allowed === false) return a.feedback ? t('autopilot.proposal.revise', { feedback: a.feedback }) : t('autopilot.journal.dossier.refused');
  return '';
}

function eventsHtml(d, now) {
  return `<ol class="ap-jd-events">${d.events.map((e) => {
    const by = e.by ? ` · ${t(`autopilot.journal.by.${e.by}`)}` : '';
    const held = e.event === 'held' ? heldText({ held: e.held, agentName: d.agentName, template: d.template }) : '';
    return `<li data-event="${escapeHtml(e.event)}"><time>${escapeHtml(when(e.at, now))}</time><span>${escapeHtml(t(`autopilot.journal.event.${e.event}`))}${escapeHtml(by)}${held ? ` · ${escapeHtml(held)}` : ''}</span></li>`;
  }).join('')}</ol>`;
}

/** The unfolded dossier. */
function bodyHtml(d, { now, redirect = null, reveal = false }) {
  const rows = [];
  if (d.kind === 'question') {
    const qs = questionsHtml(d);
    if (qs) rows.push(field(t('autopilot.journal.dossier.asked'), qs));
    if (d.item?.note) rows.push(field(t('autopilot.journal.dossier.yourAnswer'), escapeHtml(d.item.note), 'given'));
  } else if (d.kind === 'action') {
    if (d.item?.instructions) rows.push(field(t('autopilot.timeline.instructions'), `<div class="ap-jd-detail">${escapeHtml(d.item.instructions)}</div>`));
    if (d.item?.note) rows.push(field(t('autopilot.timeline.note'), escapeHtml(d.item.note), 'given'));
  } else if (d.kind === J.PERMISSION_KIND) {
    if (d.detail) rows.push(field(t('autopilot.timeline.request'), `<div class="ap-jd-detail">${escapeHtml(d.detail)}</div>`));
    if (d.answer?.feedback) rows.push(field(t('autopilot.journal.dossier.yourAnswer'), escapeHtml(d.answer.feedback), 'given'));
  } else if (d.item && d.kind === 'plan') {
    if (d.detail) rows.push(field(t('autopilot.journal.dossier.plan'), `<div class="ap-jd-detail">${escapeHtml(d.detail)}</div>`));
    const summary = d.proposal ? proposalSummary({ proposal: d.proposal }) : '';
    if (summary && d.agentId !== J.USER_AGENT) rows.push(field(t('autopilot.journal.dossier.proposed'), escapeHtml(summary)));
    if (d.item.outcome === 'revised' && d.item.note) rows.push(field(t('autopilot.journal.dossier.yourAnswer'), escapeHtml(d.item.note), 'given'));
  } else {
    if (d.detail) rows.push(field(t(d.kind === A.REPORT_KIND ? 'autopilot.journal.dossier.report' : 'autopilot.journal.dossier.plan'), `<div class="ap-jd-detail">${escapeHtml(d.detail)}</div>`));
    const summary = d.proposal ? proposalSummary({ proposal: d.proposal }) : '';
    if (summary) rows.push(field(t('autopilot.journal.dossier.proposed'), escapeHtml(summary)));
    if (d.proposal?.pr?.url) rows.push(field(t('autopilot.journal.dossier.pr'), `<a class="ap-jd-link" href="${escapeHtml(d.proposal.pr.url)}" data-external="true">#${escapeHtml(String(d.proposal.pr.number ?? ''))} ${escapeHtml(d.proposal.pr.title || '')}</a>`));
    if (d.proposal?.sessions?.length) rows.push(field(t('autopilot.journal.dossier.sessions'), escapeHtml(d.proposal.sessions.join(', '))));
    const theirs = answerText(d);
    if (theirs) rows.push(field(t('autopilot.journal.dossier.yourAnswer'), escapeHtml(theirs), 'given'));
  }
  const why = d.reason
    ? escapeHtml(d.reason)
    : `<span class="muted">${escapeHtml(t(d.id.startsWith('legacy:') ? 'autopilot.journal.dossier.noReasonLegacy' : 'autopilot.journal.dossier.noReason'))}</span>`;
  if ((d.template === 'navigator' && d.agentId !== J.USER_AGENT) || d.reason) rows.push(field(t('autopilot.journal.dossier.why'), why));
  if (d.rule) rows.push(field(t('autopilot.journal.dossier.ruleHandoff'), escapeHtml(d.rule)));
  if (d.rules?.length) rows.push(field(t('autopilot.journal.dossier.rules'), `<ul class="ap-jd-rules">${d.rules.map((r) => `<li>${escapeHtml(r)}</li>`).join('')}</ul>`));
  const changed = effectsHtml(d.effects);
  if (changed) rows.push(field(t('autopilot.journal.effects.title'), changed));
  if (d.redirects?.length) {
    rows.push(field(t('autopilot.redirect.done'), `<ul class="ap-jd-redirects">${d.redirects.map((r) => `<li><time>${escapeHtml(when(r.at, now))}</time>${r.target ? `<span class="ap-jd-redirect-target">${escapeHtml(t('autopilot.redirect.to', { name: r.target }))}</span>` : ''}<span>${escapeHtml(r.text)}</span></li>`).join('')}</ul>`, 'given'));
  }
  if (d.events.length) rows.push(field(t('autopilot.journal.dossier.timeline'), eventsHtml(d, now)));
  const form = redirect?.state ? redirectFormHtml(d, redirect) : '';
  const actions = [];
  const open = openTabFor(d.tabId);
  if (open) actions.push(`<button type="button" class="ap-jd-action" data-action="open" data-tab-ref="${escapeHtml(String(open.id))}">${escapeHtml(t('autopilot.journal.open'))}</button>`);
  if (!form && redirect?.target) actions.push(`<button type="button" class="ap-jd-action primary" data-action="redirect">${escapeHtml(t('autopilot.redirect.action'))}</button>`);
  // The Timeline leads back to the moment in the conversation.
  if (reveal && (d.item?.toolUseId || d.toolUseId || d.id)) actions.push(`<button type="button" class="ap-jd-action" data-action="reveal">${escapeHtml(t('autopilot.timeline.reveal'))}</button>`);
  // A correction is a rule to learn: the Navigator's, which follows instructions.
  if ((d.status === 'corrected' || d.status === 'rejected') && !A.isRule({ template: d.template })) {
    actions.push(`<button type="button" class="ap-jd-action" data-action="teach">${escapeHtml(t('autopilot.lessons.teach'))}</button>`);
  }
  return `<div class="ap-jd-body">${rows.join('')}${form}${actions.length ? `<div class="ap-jd-actions">${actions.join('')}</div>` : ''}</div>`;
}

/** What a decision changed outside the conversation, one line per kind of change. */
function effectsHtml(fx) {
  if (!fx) return '';
  const base = (p) => String(p || '').split(/[\\/]/).pop();
  const lines = [];
  for (const tk of fx.tickets || []) {
    lines.push(tk.created
      ? t('autopilot.journal.effects.ticketCreated', { key: tk.key })
      : t('autopilot.journal.effects.ticketMoved', { key: tk.key, from: tk.from?.name || '?', to: tk.to?.name || '?' }));
  }
  const closed = (fx.tabs || []).filter((x) => x.closed).map((x) => x.name || x.tabId);
  if (closed.length) lines.push(t('autopilot.journal.effects.closed', { names: closed.join(', ') }));
  const opened = (fx.tabs || []).filter((x) => x.opened).map((x) => x.name || x.tabId);
  if (opened.length) lines.push(t('autopilot.journal.effects.opened', { names: opened.join(', ') }));
  const removed = (fx.worktrees || []).filter((w) => w.removed).map((w) => base(w.dir));
  if (removed.length) lines.push(t('autopilot.journal.effects.worktrees', { dirs: removed.join(', ') }));
  const created = (fx.worktrees || []).filter((w) => w.created).map((w) => base(w.dir));
  if (created.length) lines.push(t('autopilot.journal.effects.worktreeCreated', { dirs: created.join(', ') }));
  const branches = (fx.branches || []).filter((b) => b.deleted).map((b) => (b.sha ? `${b.name} (${b.sha.slice(0, 7)})` : b.name));
  if (branches.length) lines.push(t('autopilot.journal.effects.branches', { names: branches.join(', ') }));
  if (fx.stacks?.length) lines.push(t('autopilot.journal.effects.stacks', { names: fx.stacks.map((x) => x.project).join(', ') }));
  if (fx.processes) lines.push(t('autopilot.journal.effects.processes', { count: fx.processes }));
  return lines.length ? `<ul class="ap-jd-effects">${lines.map((l) => `<li>${escapeHtml(l)}</li>`).join('')}</ul>` : '';
}

/** The correction being written for a dossier: to whom, the words, the options, the message as it will go. */
function redirectFormHtml(d, { state, target, sending, error }) {
  const to = target.termId == null
    ? t('autopilot.redirect.toClosed', { name: target.name || '?' })
    : t('autopilot.redirect.to', { name: target.name || '?' });
  const learns = !A.isRule({ template: d.template });
  return `<div class="ap-jd-redirect">
    <div class="ap-jd-redirect-to">${escapeHtml(to)}</div>
    <textarea class="ap-jd-redirect-text" rows="3" placeholder="${escapeHtml(t('autopilot.redirect.placeholder'))}"${sending ? ' disabled' : ''}>${escapeHtml(state.note)}</textarea>
    <label class="ap-jd-redirect-opt"><input type="checkbox" class="ap-jd-redirect-interrupt"${state.interrupt ? ' checked' : ''}${sending ? ' disabled' : ''}> ${escapeHtml(t('autopilot.redirect.interrupt'))}</label>
    ${learns ? `<label class="ap-jd-redirect-opt"><input type="checkbox" class="ap-jd-redirect-teach"${state.teach ? ' checked' : ''}${sending ? ' disabled' : ''}> ${escapeHtml(t('autopilot.redirect.teach', { agent: agentName(d) }))}</label>` : ''}
    <details class="ap-jd-redirect-preview"><summary>${escapeHtml(t('autopilot.redirect.preview'))}</summary><pre>${escapeHtml(Redirect.messageOf(d, state.note || t('autopilot.redirect.placeholder')))}</pre></details>
    ${error ? `<div class="ap-jd-redirect-error">${escapeHtml(error)}</div>` : ''}
    <div class="ap-jd-redirect-actions">
      <button type="button" class="ap-jd-action primary ap-jd-redirect-send"${sending || !state.note.trim() ? ' disabled' : ''}>${escapeHtml(t(sending ? 'autopilot.redirect.sending' : 'autopilot.redirect.send'))}</button>
      <button type="button" class="ap-jd-action ap-jd-redirect-cancel"${sending ? ' disabled' : ''}>${escapeHtml(t('autopilot.redirect.cancel'))}</button>
    </div>
  </div>`;
}

function rowHtml(d, opts) {
  const open = opts.expanded.has(d.id);
  const redirect = open ? opts.redirectOf?.(d) : null;
  return `<li class="ap-jd${open ? ' open' : ''}" data-id="${escapeHtml(d.id)}" data-status="${escapeHtml(d.status)}">${headHtml(d, { ...opts, open })}${open ? bodyHtml(d, { ...opts, redirect }) : ''}</li>`;
}

function listHtml(list, opts) {
  if (!list.length) return '';
  const out = [];
  let day = null;
  for (const d of list) {
    const label = dayLabel(d.at, opts.now);
    if (label !== day) {
      day = label;
      out.push(`<li class="ap-jd-day">${escapeHtml(label)}</li>`);
    }
    out.push(rowHtml(d, opts));
  }
  return out.join('');
}

// ── Mounting ─────────────────────────────────────────────────────────────────

/**
 * Draw the journal into `host` and keep it current while the host is on the page.
 * @param {HTMLElement} host
 * @param {{ scope?: 'cockpit'|'session', projectId?: string|null, getTab?: () => ({ tabId: string, topic?: Object }|null), isActive?: () => boolean }} [opts]
 *   `projectId`: a project's Cockpit starts filtered on it (removable);
 *   `getTab`: the session the side panel belongs to;
 *   `isActive`: whether drawing is worth it now (a folded section, a tab in
 *   the background): a change while it is not waits for `redraw()`;
 *   `timeline`: in a session, its Timeline: `getItems()` gives the decision
 *   points read from its transcript (shared/session-timeline.js),
 *   `isLoading()` whether they are still being read, and
 *   `onReveal(dossier)` shows one in the conversation
 * @returns {{ dispose: () => void, redraw: () => void }}
 */
function mount(host, { scope = 'cockpit', projectId = null, getTab = null, isActive = null, timeline = null } = {}) {
  let disposed = false;
  let shown = PAGE;
  const expanded = new Set();
  /** id -> the correction being written ({ note, interrupt, teach }), kept across redraws. */
  const drafts = new Map();
  const sending = new Set();
  const errors = new Map();

  /** What a dossier's redirect needs drawn: its target, and the draft if one is open. */
  const redirectOf = (d) => {
    if (!Redirect.canRedirect(d)) return null;
    const target = Redirect.targetOf(d, { labels: autopilotJournalState.get().labels });
    if (!target || (target.termId == null && !target.label?.cliSessionId)) return null;
    return { target, state: drafts.get(d.id) || null, sending: sending.has(d.id), error: errors.get(d.id) || null };
  };
  /** Focus in a correction being written: a redraw would take the caret away. */
  const writing = () => !!document.activeElement?.closest?.('.ap-jd-redirect') && host.contains(document.activeElement);
  const key = scope === 'cockpit' ? `cockpit:${projectId || ''}` : 'session';
  const filters = _filters.get(key) || (scope === 'session' ? timelineFilters() : { ...emptyFilters(), projectIds: projectId ? [projectId] : [] });
  _filters.set(key, filters);

  host.classList.add('ap-journal', `ap-journal-${scope}`);
  host.hidden = false;
  host.innerHTML = `
    ${scope === 'cockpit' ? `<div class="ap-journal-head">
      <h3>${escapeHtml(t('autopilot.journal.title'))}</h3>
      <span class="dash-muted">${escapeHtml(t('autopilot.journal.subtitle'))}</span>
    </div>` : ''}
    <div class="ap-jf">
      <div class="ap-jf-top">
        <input type="search" class="ap-jf-search" placeholder="${escapeHtml(t(scope === 'session' ? 'autopilot.timeline.search' : 'autopilot.journal.filter.search'))}" aria-label="${escapeHtml(t('autopilot.journal.filter.search'))}">
        <button type="button" class="ap-jf-reset" hidden>${escapeHtml(t('autopilot.journal.filter.reset'))}</button>
      </div>
      <div class="ap-jf-groups"></div>
    </div>
    <div class="ap-jd-count"></div>
    <ol class="ap-jd-list"></ol>
    <div class="ap-jd-empty" hidden></div>
    <button type="button" class="ap-jd-more" hidden></button>`;
  const search = host.querySelector('.ap-jf-search');
  const groupsEl = host.querySelector('.ap-jf-groups');
  const countEl = host.querySelector('.ap-jd-count');
  const listEl = host.querySelector('.ap-jd-list');
  const emptyEl = host.querySelector('.ap-jd-empty');
  const moreEl = host.querySelector('.ap-jd-more');
  const resetEl = host.querySelector('.ap-jf-reset');
  search.value = filters.query || '';

  /**
   * What the place shows before its filters: every dossier for the Cockpit
   * (the agents' only: a tool's permission is the user's own), the session's
   * Timeline for a session (its transcript's moments joined to the journal).
   */
  function scopedList() {
    const all = allDecisions();
    if (scope !== 'session') return all.filter((d) => d.agentId !== J.USER_AGENT);
    const tab = getTab?.() || null;
    if (!tab?.tabId) return [];
    // Every id this conversation's tab has had: a restart gives it a new one.
    // They are all about this tab now: a redirect goes to it, and does not
    // reopen the session an account switch left behind.
    const tabId = String(tab.tabId);
    const mine = J.filterDecisions(all, { tabIds: tabIdsOfSession(tabId, tab.sessionIds || tab.cliSessionId || null) })
      .map((d) => (d.tabId === tabId ? d : { ...d, tabId }));
    return Timeline.timelineOf(timeline?.getItems?.() || [], mine, tab);
  }

  /** A row's dossier, as the place lists it (a Timeline's carry their transcript item). */
  const findDossier = (id) => (id ? scopedList().find((x) => x.id === id) || null : null);
  const baseFilters = () => (scope === 'session' ? timelineFilters() : { ...emptyFilters(), projectIds: projectId ? [projectId] : [] });

  let stale = false;
  const draw = (force = false) => {
    if (disposed) return;
    if (!host.isConnected) { dispose(); return; }
    if (!force && ((isActive && !isActive()) || writing())) { stale = true; return; }
    stale = false;
    const now = Date.now();
    const scoped = scopedList();
    const list = scope === 'session' ? Timeline.filterTimeline(scoped, filters) : J.filterDecisions(scoped, filters);
    groupsEl.innerHTML = filtersHtml(scoped, filters, { scope });
    resetEl.hidden = !isFiltered(filters, baseFilters());
    countEl.textContent = list.length ? t(scope === 'session' ? 'autopilot.timeline.count' : 'autopilot.journal.filter.count', { count: list.length }) : '';
    const page = list.slice(0, shown);
    listEl.innerHTML = listHtml(page, { scope, expanded, now, redirectOf, reveal: scope === 'session' && !!timeline?.onReveal });
    emptyEl.hidden = !!list.length;
    emptyEl.textContent = list.length ? '' : timeline?.isLoading?.() ? t('common.loading') : (scoped.length ? t('autopilot.journal.filter.noMatch') : t(scope === 'session' ? 'autopilot.timeline.empty' : 'autopilot.journal.empty'));
    const rest = list.length - page.length;
    moreEl.hidden = rest <= 0;
    moreEl.textContent = rest > 0 ? t('autopilot.journal.filter.more', { count: Math.min(rest, PAGE) }) : '';
  };

  function toggle(group, value) {
    if (group === 'days') { filters.days = filters.days === Number(value) ? null : Number(value); return; }
    const list = filters[group];
    if (!Array.isArray(list)) return;
    const i = list.indexOf(value);
    if (i >= 0) list.splice(i, 1);
    else list.push(value);
  }

  let searchTimer = null;
  const onInput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { filters.query = search.value; shown = PAGE; draw(true); }, 150);
  };

  const onClick = (e) => {
    const target = e.target;
    const chipEl = target.closest?.('.ap-jf-chip, .ap-jf-scope, .ap-jd-crumb[data-group]');
    if (chipEl && host.contains(chipEl)) {
      e.preventDefault();
      e.stopPropagation();
      const { group, value } = chipEl.dataset;
      // A crumb adds its filter; the same crumb again does nothing more.
      if (chipEl.classList.contains('ap-jd-crumb')) {
        if (!filters[group].includes(value)) filters[group].push(value);
      } else {
        toggle(group, value);
      }
      shown = PAGE;
      draw(true);
      return;
    }
    if (target.closest?.('.ap-jf-reset')) {
      Object.assign(filters, baseFilters());
      search.value = '';
      shown = PAGE;
      draw(true);
      return;
    }
    if (target.closest?.('.ap-jd-more')) { shown += PAGE; draw(true); return; }
    const link = target.closest?.('.ap-jd-link');
    if (link) {
      e.preventDefault();
      window.electron_api?.dialog?.openExternal?.(link.getAttribute('href'));
      return;
    }
    const inForm = target.closest?.('.ap-jd-redirect');
    if (inForm) {
      const d = findDossier(inForm.closest('.ap-jd')?.dataset.id);
      if (!d) return;
      if (target.closest('.ap-jd-redirect-send')) { sendRedirect(d); return; }
      if (target.closest('.ap-jd-redirect-cancel')) { drafts.delete(d.id); errors.delete(d.id); draw(true); }
      return;
    }
    const action = target.closest?.('.ap-jd-action');
    if (action) {
      const row = action.closest('.ap-jd');
      const d = row && findDossier(row.dataset.id);
      if (d) runAction(action.dataset.action, d, action);
      return;
    }
    const head = target.closest?.('.ap-jd-head');
    if (head) {
      const id = head.closest('.ap-jd')?.dataset.id;
      if (!id) return;
      if (expanded.has(id)) expanded.delete(id);
      else expanded.add(id);
      draw(true);
    }
  };

  async function sendRedirect(d) {
    const draft = drafts.get(d.id);
    if (!draft || !draft.note.trim() || sending.has(d.id)) return;
    sending.add(d.id);
    errors.delete(d.id);
    draw(true);
    const res = await Redirect.redirect(d, { note: draft.note, interrupt: draft.interrupt, labels: autopilotJournalState.get().labels });
    sending.delete(d.id);
    if (disposed) return;
    if (!res.ok) {
      errors.set(d.id, t('autopilot.redirect.failed', { error: res.error || '' }));
      draw(true);
      return;
    }
    drafts.delete(d.id);
    draw(true);
    require('./Toast').showToast({ type: 'success', message: t('autopilot.redirect.sent', { name: res.name || '' }) });
    if (draft.teach) {
      require('./AutopilotLessons').openTeachModal({ projectId: d.projectId, agentId: d.agentId, label: agentName(d), summary: d.proposal ? proposalSummary({ proposal: d.proposal }) : '' });
    }
  }

  function runAction(action, d, el) {
    if (action === 'reveal') { timeline?.onReveal?.(d); return; }
    if (action === 'redirect') {
      drafts.set(d.id, { note: '', interrupt: true, teach: false });
      errors.delete(d.id);
      draw(true);
      [...host.querySelectorAll('.ap-jd')].find((r) => r.dataset.id === d.id)?.querySelector('.ap-jd-redirect-text')?.focus();
      return;
    }
    if (action === 'open') {
      const id = el.dataset.tabRef;
      const terminals = require('../../state/terminals.state').terminalsState.get().terminals;
      const k = [...terminals.keys()].find((x) => String(x) === id);
      if (k !== undefined) require('./TerminalManager').revealTab?.(k);
      return;
    }
    if (action === 'teach') {
      const summary = d.proposal ? proposalSummary({ proposal: d.proposal }) : '';
      require('./AutopilotLessons').openTeachModal({ projectId: d.projectId, agentId: d.agentId, label: agentName(d), summary });
    }
  }

  // The correction's words and options live in `drafts`, so a redraw puts them back.
  const onFormInput = (e) => {
    const form = e.target.closest?.('.ap-jd-redirect');
    if (!form) return;
    const id = form.closest('.ap-jd')?.dataset.id;
    const draft = id && drafts.get(id);
    if (!draft) return;
    if (e.target.classList.contains('ap-jd-redirect-text')) {
      draft.note = e.target.value;
      const d = findDossier(id);
      const pre = form.querySelector('.ap-jd-redirect-preview pre');
      if (d && pre) pre.textContent = Redirect.messageOf(d, draft.note || t('autopilot.redirect.placeholder'));
      const send = form.querySelector('.ap-jd-redirect-send');
      if (send) send.disabled = !draft.note.trim();
    } else if (e.target.classList.contains('ap-jd-redirect-interrupt')) {
      draft.interrupt = e.target.checked;
    } else if (e.target.classList.contains('ap-jd-redirect-teach')) {
      draft.teach = e.target.checked;
    }
  };
  // Leaving the form: what changed meanwhile is drawn.
  const onFocusOut = () => setTimeout(() => { if (stale && !writing()) draw(); }, 0);
  host.addEventListener('click', onClick);
  host.addEventListener('input', onFormInput);
  host.addEventListener('change', onFormInput);
  host.addEventListener('focusout', onFocusOut);
  search.addEventListener('input', onInput);
  const unsubscribe = autopilotJournalState.subscribe(() => draw());
  draw(true);

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(searchTimer);
    unsubscribe?.();
    host.removeEventListener('click', onClick);
    host.removeEventListener('input', onFormInput);
    host.removeEventListener('change', onFormInput);
    host.removeEventListener('focusout', onFocusOut);
    search.removeEventListener('input', onInput);
  }
  return { dispose, redraw: () => draw(true), isStale: () => stale };
}

/** Back to the filters a place starts with (tests). */
function _resetFilters() {
  _filters.clear();
}

module.exports = { mount, whatText, dayLabel, _resetFilters };
