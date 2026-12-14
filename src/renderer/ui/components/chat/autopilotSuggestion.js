/**
 * An Autopilot proposal where the user meets it: on the session's question or
 * plan card, and on the dashboard board's card (design/autopilot.md).
 *
 * "Navigator suggests: …", with Confirm (main applies it, the session
 * carries on as if the user had answered) and Dismiss (the prompt stays the
 * user's, and counts against the agent's accuracy; a toast then offers to
 * teach the agent a rule). While the agent thinks it says so; when it
 * abstains or fails it says that too, so a quiet card never reads as "the
 * Autopilot is off". An agent in AUTO whose proposal a gate or the hourly cap
 * holds says why it waits; once the Autopilot has answered, alone or on
 * Confirm, the card keeps a line saying who answered what.
 */

'use strict';

const { t } = require('../../../i18n');
const { escapeHtml } = require('../../../utils');
const { autopilotState, proposalFor, handledFor } = require('../../../state/autopilot.state');
const { companionSvg } = require('../companion');
const A = require('../../../../shared/autopilot');
const { showSelectedPreview } = require('./questionPreview');

/** The name an agent goes by: its own for a custom one, its template's otherwise. */
function agentLabel(p) {
  if (p?.agentName) return p.agentName;
  if (p?.template) return t(`autopilot.template.${p.template}.name`);
  return t('autopilot.agent');
}

/** Session names in a sentence, each quoted the way the language quotes a name. */
const quotedNames = (names) => (names || []).filter(Boolean).map((name) => t('autopilot.stall.quoted', { name })).join(', ');

/** What the proposal says, in one line. */
function proposalSummary(p) {
  const prop = p?.proposal;
  if (!prop) return '';
  if (prop.decision === 'answer') return Object.values(prop.answers || {}).join(' · ');
  // A report to the pilot: what becomes of it. Its decisions belong to no
  // other kind, so they are read without one: the journal's callers pass the
  // proposal alone, and a report read as a plan said "Revise the plan:".
  if (A.REPORT_DECISIONS.includes(prop.decision)) return t(`autopilot.proposal.report.${prop.decision}`);
  if (prop.decision === 'approve') return t('autopilot.proposal.approve');
  if (prop.decision === 'land') return t('autopilot.proposal.land', { topic: prop.topic || '' });
  if (prop.decision === 'finish') return t('autopilot.proposal.finish', { topic: prop.topic || '' });
  if (prop.decision === 'close-pilot') return t('autopilot.proposal.closePilot', { topic: prop.topic || '' });
  // The session is not named: a tab's name is often the first words of its
  // first prompt, which read as part of the sentence. The card sits in that
  // session or under its pull request, and the journal shows the tab beside it.
  if (prop.decision === 'send') return t(`autopilot.mechanic.${prop.code}`, { check: prop.check || 'CI', base: prop.base || 'main' });
  if (prop.decision === 'revise') return t('autopilot.proposal.revise', { feedback: prop.feedback || '' });
  // The Navigator, on a topic that stalled: who it tells the pilot about.
  if (prop.decision === 'relay') return t('autopilot.proposal.relay', { sessions: quotedNames(prop.sessions) });
  // The Navigator, on a finished session's unread result: what it passed on.
  if (prop.decision === 'result') return t('autopilot.proposal.result', { session: prop.sessions?.[0] || '', line: prop.line || '' });
  return '';
}

/**
 * Whether a proposal's sessions are drawn as boxes to tick: the Ground crew's
 * finished sessions of a topic, from two on. One session alone has Dismiss.
 */
function pickable(p) {
  return p?.kind === 'landed' && p.proposal?.decision === 'finish' && !p.plan?.pilot && (p.plan?.sessions?.length || 0) > 1;
}

/**
 * The Ground crew's sessions whose last result the user has not seen yet, by
 * tab id. Read from the tabs as they are now, not from the plan: the plan was
 * made when the session finished, and reading it is what clears the mark.
 */
function unreadTabs(p) {
  if (p?.kind !== 'landed' || !Array.isArray(p.plan?.sessions)) return new Set();
  const terminals = require('../../../state/terminals.state').terminalsState.get().terminals;
  return new Set(p.plan.sessions.filter((s) => terminals?.get?.(s.tabId)?.unseenResultAt).map((s) => String(s.tabId)));
}

/** A session's name as a link to it: what the user reads before it closes. */
function sessionLinkHtml(s, text = s.name || String(s.tabId), extra = '') {
  return `<button type="button" class="autopilot-session-link${extra}" data-tab-id="${escapeHtml(String(s.tabId))}" title="${escapeHtml(t('autopilot.land.openUnread'))}">${escapeHtml(text)}</button>`;
}

/**
 * The Ground crew's sessions as boxes, ticked unless the user unticked them.
 * An unread one's name opens it instead of ticking the box.
 */
function picksHtml(p, unread) {
  const out = new Set((p.excluded || []).map(String));
  const rows = p.plan.sessions.map((s) => {
    const id = String(s.tabId);
    const name = s.name || id;
    const box = `<input type="checkbox" class="autopilot-pick-box" data-request-id="${escapeHtml(p.requestId)}" data-tab-id="${escapeHtml(id)}"${out.has(id) ? '' : ' checked'}`;
    return unread.has(id)
      ? `<li><label class="autopilot-pick">${box} aria-label="${escapeHtml(name)}"></label>${sessionLinkHtml(s)}</li>`
      : `<li><label class="autopilot-pick">${box}><span>${escapeHtml(name)}</span></label></li>`;
  }).join('');
  return `<ul class="autopilot-picks" aria-label="${escapeHtml(t('autopilot.land.pickSessions'))}"><li class="autopilot-picks-head">${escapeHtml(t('autopilot.land.pickSessions'))}</li>${rows}</ul>`;
}

/**
 * A step as markup. The one naming the sessions about to close has each
 * unread one as a link to it; every other step is its text.
 */
function stepHtml(step, unread) {
  if (typeof step === 'string') return escapeHtml(step);
  if (!step.sessions.some((s) => unread.has(String(s.tabId)))) return escapeHtml(step.text);
  const mark = '\u0001';
  const [before, after = ''] = t('autopilot.land.sessionNames', { names: mark }).split(mark);
  const names = step.sessions.map((s) => (unread.has(String(s.tabId)) ? sessionLinkHtml(s) : escapeHtml(s.name || String(s.tabId)))).join(', ');
  return `${escapeHtml(before)}${names}${escapeHtml(after)}`;
}

/**
 * What a proposal will do beyond its one line: for the Ground crew's landing,
 * why it can go and what it closes, removes and keeps. Drawn as a
 * quiet list under the line, across the whole card, so the board's narrow
 * column does not squeeze it beside the companion.
 */
function proposalSteps(p) {
  return stepsOf(p).map((s) => (typeof s === 'string' ? s : s.text));
}

/**
 * The steps, the one naming the sessions about to close kept with those
 * sessions (`{ text, sessions }`) so the card can link the unread ones.
 */
function stepsOf(p) {
  const prop = p?.proposal;
  // The Mechanic's: which pull request the prompt is about.
  if (prop?.decision === 'send' && prop.pr) return [`#${prop.pr.number} ${prop.pr.title || ''}`.trim()];
  // The Navigator's relay: since when nothing moves, and what each session
  // said last, which is what the pilot will read.
  if (prop?.decision === 'relay') {
    const sessions = Array.isArray(p.plan?.sessions) ? p.plan.sessions : [];
    const since = Math.min(...sessions.map((x) => x.restedAt).filter(Number.isFinite));
    const steps = Number.isFinite(since) ? [t('autopilot.stall.since', { time: new Date(since).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) })] : [];
    const { firstLine } = require('../../../services/PilotStalls');
    for (const x of sessions) {
      const words = firstLine(x.excerpt);
      if (words) steps.push(t('autopilot.stall.lastWords', { session: t('autopilot.stall.quoted', { name: x.name }), words }));
    }
    return steps;
  }
  if (!['land', 'finish', 'close-pilot'].includes(prop?.decision)) return [];
  const steps = [];
  // Why a pilot can go: its tickets are done, or its own pull requests merged.
  if (prop.why) steps.push(t(prop.why === 'prs' ? 'autopilot.land.pilotWhyPrs' : 'autopilot.land.pilotWhyTickets'));
  // A finished session is named: they are the tabs about to close. From two
  // on they are boxes to tick instead (picksHtml).
  if (Array.isArray(prop.sessions) && prop.decision === 'finish' && !pickable(p)) {
    const text = t('autopilot.land.sessionNames', { names: prop.sessions.join(', ') });
    // The journal passes the proposal alone: no plan, only the names.
    const out = new Set((p.excluded || []).map(String));
    const sessions = Array.isArray(p.plan?.sessions) ? p.plan.sessions.filter((s) => !out.has(String(s.tabId))) : [];
    steps.push(sessions.length ? { text, sessions } : text);
  }
  // Closed on its own report while its ticket stays open: the ticket the user
  // is asked to leave as it is.
  if (Array.isArray(prop.ticketsOpen) && prop.ticketsOpen.length) steps.push(t('autopilot.land.ticketsOpen', { tickets: prop.ticketsOpen.join(', ') }));
  if (typeof prop.sessions === 'number') steps.push(t('autopilot.land.sessions', { count: prop.sessions }));
  if (prop.worktrees) {
    steps.push(t('autopilot.land.worktrees', { count: prop.worktrees }));
    if (prop.decision !== 'land') steps.push(t('autopilot.land.cleanup'));
  }
  if (prop.kept) steps.push(t('autopilot.land.kept', { count: prop.kept }));
  return steps;
}

/** The same steps on one line, for the day's list. */
function proposalDetail(p) {
  return proposalSteps(p).join(' · ');
}

/** Why a proposal of an agent in AUTO waits for the user, or ''. */
function heldText(p) {
  if (p?.held?.reason === 'gate') return t('autopilot.held.gate', { gate: t(`autopilot.gate.${p.held.gate}`) });
  if (p?.held?.reason === 'cap') return t('autopilot.held.cap', { agent: agentLabel(p), count: p.held.cap });
  if (p?.held?.reason === 'active') return t('autopilot.held.active');
  if (p?.held?.reason === 'pilot') return t('autopilot.held.pilot');
  if (p?.held?.reason === 'unread') return t('autopilot.held.unread');
  if (p?.held?.reason === 'noTicket') return t('autopilot.held.noTicket');
  if (p?.held?.reason === 'ticketOpen') return t('autopilot.held.ticketOpen');
  if (p?.held?.reason === 'ticket') return t('autopilot.held.ticket');
  return '';
}

/** Who answered a settled prompt, and what: the line the session's card keeps. */
function handledHtml(p) {
  if (!p?.appliedBy) return '';
  const key = p.appliedBy === 'auto' ? 'autopilot.handled.auto' : 'autopilot.handled.confirmed';
  const face = companionSvg({ template: p.template, id: p.agentId, state: 'awake', size: 18 });
  return `<div class="autopilot-suggestion" data-status="handled" title="${escapeHtml(p.proposal?.reason || '')}">${face}<span class="autopilot-text">${escapeHtml(t(key, { agent: agentLabel(p) }))} <span class="autopilot-summary">${escapeHtml(proposalSummary(p))}</span></span></div>`;
}

/**
 * The suggestion as markup, or '' when there is none.
 * @param {Object|null} p a proposal from the autopilot state
 */
function suggestionHtml(p) {
  if (!p) return '';
  const who = escapeHtml(agentLabel(p));
  // The agent's companion, as on the dashboard's strip.
  const face = companionSvg({ template: p.template, id: p.agentId, state: p.status === 'thinking' ? 'thinking' : 'awake', size: 18 });
  if (p.status === 'thinking') {
    return `<div class="autopilot-suggestion" data-status="thinking">${face}<span class="autopilot-text">${escapeHtml(t('autopilot.proposal.thinking', { agent: agentLabel(p) }))}</span></div>`;
  }
  if (p.status === 'inherited') {
    // A red check main fails too: said, nothing to confirm.
    const inh = p.proposal?.inherited || {};
    return `<div class="autopilot-suggestion" data-status="inherited">${face}<span class="autopilot-text">${escapeHtml(t('autopilot.mechanic.inherited', { agent: agentLabel(p), checks: (inh.checks || []).join(', '), base: inh.base || 'main' }))}</span></div>`;
  }
  if (p.status === 'abstained' || p.status === 'failed') {
    // A rule of the user's left it to them: said with the rule, so it reads as obeyed, not as a gap.
    const key = p.status === 'failed' ? 'autopilot.proposal.failed' : p.rule ? 'autopilot.proposal.leftByRule' : 'autopilot.proposal.abstained';
    // Why: the failure, or what the agent said when it abstained.
    const why = p.error || p.reason || '';
    return `<div class="autopilot-suggestion" data-status="${p.status}"${why ? ` title="${escapeHtml(why)}"` : ''}>${face}<span class="autopilot-text">${escapeHtml(t(key, { agent: agentLabel(p), rule: p.rule || '' }))}</span></div>`;
  }
  if (p.status !== 'ready') return '';
  const held = heldText(p);
  const steps = stepsOf(p);
  // The crew's sessions with a result still unread: each name opens its
  // session, and so does the line saying the crew waits for that read.
  const unread = unreadTabs(p);
  const firstUnread = p.plan?.sessions?.find((s) => unread.has(String(s.tabId)));
  const heldLine = !held ? ''
    : p.held?.reason === 'unread' && firstUnread ? sessionLinkHtml(firstUnread, held, ' autopilot-held')
      : `<span class="autopilot-held">${escapeHtml(held)}</span>`;
  // A session that reported its work done over a ticket still open: the two
  // ways to settle it, named, rather than a bare Confirm / Dismiss.
  const open = Array.isArray(p.proposal?.ticketsOpen) ? p.proposal.ticketsOpen : [];
  const confirmLabel = open.length ? t('autopilot.land.markDone', { keys: open.join(', ') }) : t('autopilot.proposal.confirm');
  const dismissLabel = open.length ? t('autopilot.land.keepOpen') : t('autopilot.proposal.dismiss');
  // Answered in part: the rest is the user's, so the answers go into the
  // question card rather than to the session.
  const missing = p.proposal?.missing?.length || 0;
  const left = missing ? `<span class="autopilot-held">${escapeHtml(t('autopilot.proposal.leftToYou', { count: missing }))}</span>` : '';
  const picks = pickable(p) ? picksHtml(p, unread) : '';
  // An agent tried to wake one of its finished sessions (AutopilotCrew.refuseSend):
  // the moment the user is reminded the closing waits for them.
  const raised = p.raised?.at
    ? `<span class="autopilot-held">${escapeHtml(t('autopilot.land.raised', { session: (p.raised.sessions || []).join(', '), time: new Date(p.raised.at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }))}</span>`
    : '';
  // Every session unticked: nothing left to close, Dismiss says it.
  const none = picks && (p.proposal?.sessions?.length || 0) === 0;
  const apply = missing
    ? `<button type="button" class="autopilot-btn autopilot-confirm autopilot-prefill" data-request-id="${escapeHtml(p.requestId)}" title="${escapeHtml(t('autopilot.proposal.prefillTitle'))}">${escapeHtml(t('autopilot.proposal.prefill'))}</button>`
    : `<button type="button" class="autopilot-btn autopilot-confirm" data-request-id="${escapeHtml(p.requestId)}"${none ? ' disabled data-empty="true"' : ''}>${escapeHtml(confirmLabel)}</button>`;
  return `<div class="autopilot-suggestion" data-status="ready"${held ? ' data-held="true"' : ''} title="${escapeHtml(p.proposal?.reason || '')}">
    ${face}
    <span class="autopilot-text"><span class="autopilot-lead"><strong>${who}</strong> ${escapeHtml(t('autopilot.proposal.suggests'))} </span><span class="autopilot-summary">${escapeHtml(proposalSummary(p))}</span>${left}${heldLine}${raised}</span>
    ${picks}
    ${steps.length ? `<ul class="autopilot-steps">${steps.map((s) => `<li>${stepHtml(s, unread)}</li>`).join('')}</ul>` : ''}
    <span class="autopilot-actions">
      ${apply}
      <button type="button" class="autopilot-btn autopilot-dismiss" data-request-id="${escapeHtml(p.requestId)}" title="${escapeHtml(open.length ? t('autopilot.land.keepOpenTitle') : t('autopilot.proposal.dismissTitle'))}">${escapeHtml(dismissLabel)}</button>
    </span>
  </div>`;
}

/**
 * Select a proposal's answers in the session's question card, the way the
 * user would click them: an option whose label matches, else the free answer
 * field. The user then walks the card and answers what is left; how their
 * answer compares with the proposal still counts (AutopilotService.onResolved).
 * @returns {boolean} whether the card was found
 */
function prefillQuestionCard(requestId, answers) {
  const card = [...document.querySelectorAll('.chat-question-card:not(.resolved)')].find((c) => c.dataset.requestId === String(requestId));
  if (!card || !answers) return false;
  let questions;
  try { questions = JSON.parse(card.dataset.questions || '[]'); } catch { return false; }
  questions.forEach((q, i) => {
    const answer = answers[q.question];
    const group = card.querySelector(`.chat-question-group[data-step="${i}"]`);
    if (!answer || !group) return;
    const options = [...group.querySelectorAll('.chat-question-option')];
    const wanted = q.multiSelect ? answer.split(', ') : [answer];
    const hits = options.filter((o) => wanted.includes(o.dataset.label));
    const custom = group.querySelector('.chat-question-custom-input');
    if (hits.length === wanted.length) {
      options.forEach((o) => o.classList.toggle('selected', hits.includes(o)));
      if (custom) custom.value = '';
    } else if (custom) {
      options.forEach((o) => o.classList.remove('selected'));
      custom.value = answer;
    }
    showSelectedPreview(group);
  });
  // Then on to the first question left to the user, through Next as they
  // would: a card still showing a step just filled looked like nothing
  // happened. Never past the last step, so nothing is sent on their behalf.
  const next = card.querySelector('.chat-question-submit');
  for (let i = 0; i < questions.length && next?.dataset.action === 'next' && answers[questions[Number(card.dataset.currentStep)]?.question]; i++) next.click();
  card.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  return true;
}

/** Confirm or Dismiss, from wherever the suggestion is drawn. Returns whether it handled the click. */
function handleSuggestionClick(e) {
  // An unread session of the Ground crew's: its tab, where the result is to
  // read. dataset ids are strings, PTY tab ids numbers.
  const link = e.target.closest?.('.autopilot-session-link');
  if (link) {
    e.stopPropagation();
    const terminals = require('../../../state/terminals.state').terminalsState.get().terminals;
    const id = [...terminals.keys()].find((k) => String(k) === link.dataset.tabId);
    if (id != null) require('../TerminalManager').revealTab(id);
    return true;
  }
  // A session of the Ground crew's list: the click on its box ticks or
  // unticks it. One on its name reaches the box through the label; either
  // way it stays inside the card (a board card's click opens the session).
  const pick = e.target.closest?.('.autopilot-pick');
  if (pick) {
    e.stopPropagation();
    const box = e.target.matches?.('.autopilot-pick-box') ? e.target : null;
    if (box) require('../../../services/AutopilotCrew').toggleSession(box.dataset.requestId, box.dataset.tabId);
    return true;
  }
  const btn = e.target.closest?.('.autopilot-confirm, .autopilot-dismiss');
  if (!btn) return false;
  e.stopPropagation();
  const api = window.electron_api?.autopilot;
  const requestId = btn.dataset.requestId;
  btn.disabled = true;
  const p = proposalFor(requestId);
  // The crew acts in the renderer (services/AutopilotCrew.js), the rest in main.
  if (p && A.CREW_KINDS.includes(p.kind)) {
    const crew = require('../../../services/AutopilotCrew');
    if (btn.classList.contains('autopilot-confirm')) crew.confirm(requestId);
    else crew.dismiss(requestId);
    return true;
  }
  if (btn.classList.contains('autopilot-prefill')) {
    prefillQuestionCard(requestId, p?.proposal?.answers);
    btn.disabled = false;
    return true;
  }
  if (btn.classList.contains('autopilot-confirm')) {
    api?.confirm(requestId);
    return true;
  }
  api?.dismiss(requestId);
  // The moment it got it wrong is the moment to say what it should do.
  if (p?.projectId && p.agentId) {
    const label = agentLabel(p);
    require('../Toast').showToast({
      type: 'info',
      message: t('autopilot.lessons.dismissed', { agent: label }),
      action: t('autopilot.lessons.teach'),
      onAction: () => require('../AutopilotLessons').openTeachModal({ projectId: p.projectId, agentId: p.agentId, label, summary: proposalSummary(p) }),
    });
  }
  return true;
}

/**
 * Keep a suggestion strip on a session's question or plan card, current with
 * the autopilot state, until the card is answered or leaves the page.
 * @returns {() => void} dispose
 */
function attachSuggestion(cardEl, requestId) {
  const host = document.createElement('div');
  host.className = 'chat-autopilot';
  cardEl.insertBefore(host, cardEl.firstChild?.nextSibling || null);
  const draw = () => {
    if (!cardEl.isConnected) { dispose(); return; }
    const done = handledFor(requestId);
    if (done) {
      // Settled by the Autopilot: say who answered, then stop following. The
      // card's own label read "answered elsewhere"; it was this agent.
      host.innerHTML = handledHtml(done);
      const label = cardEl.querySelector('.chat-perm-timer.stale');
      if (label) label.textContent = t('autopilot.handled.label', { agent: agentLabel(done) });
      stop();
      return;
    }
    // Answered elsewhere: the Autopilot's own answer is about to be said
    // (handledFor), so keep the line, empty, rather than drop it. Answered
    // here, there is nothing more to say.
    if (cardEl.classList.contains('resolved')) {
      if (cardEl.dataset.settledElsewhere) { host.innerHTML = ''; return; }
      dispose();
      return;
    }
    host.innerHTML = suggestionHtml(proposalFor(requestId));
  };
  const onClick = (e) => handleSuggestionClick(e);
  host.addEventListener('click', onClick);
  const unsubscribe = autopilotState.subscribe(draw);
  let stopped = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    host.removeEventListener('click', onClick);
  }
  function dispose() {
    stop();
    host.remove();
  }
  draw();
  return dispose;
}

/**
 * The Mechanic's relay to remote sessions, as the Cockpit's card and the
 * session's Autopilot box both show it: a switch of its own under the agent,
 * with a verb saying what it allows, so it does not read as a third mode
 * beside ASK and AUTO. Off, the user is only notified. Empty for any other agent.
 */
function remoteRowHtml(agent) {
  if (agent?.template !== 'mechanic') return '';
  const on = A.relaysToRemote(agent);
  return `<label class="autopilot-remote" title="${escapeHtml(t('autopilot.mechanic.remoteSwitchTitle'))}">
      <span class="autopilot-switch"><input type="checkbox" class="autopilot-remote-toggle" ${on ? 'checked' : ''}><span class="autopilot-switch-track"></span></span>
      <span class="autopilot-remote-label">${escapeHtml(t('autopilot.mechanic.remoteSwitch'))}</span>
    </label>`;
}

module.exports = { remoteRowHtml, agentLabel, proposalSummary, proposalSteps, proposalDetail, heldText, handledHtml, suggestionHtml, handleSuggestionClick, prefillQuestionCard, attachSuggestion };
