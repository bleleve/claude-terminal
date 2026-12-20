/**
 * Redirect an agent's decision after the fact: from its dossier in the
 * journal, the user tells the session the decision reached (or the topic's
 * pilot) what they wanted instead.
 *
 * An applied decision cannot be taken back where it landed: an answer given
 * to a session's question is in its conversation, and the session has gone
 * on from it. What can be done, for every decision that reached a session,
 * is to say so to that session, in the user's own words, with what the agent
 * decided quoted so the session knows what to undo. That is all this does:
 *
 *   - which decisions qualify (canRedirect): one the agent applied, alone or
 *     on the user's Confirm, that reached a conversation: an answer to a
 *     question or a plan, a fix the Mechanic sent, a report passed to the
 *     pilot or set aside, a stall or a result relayed to the pilot. A
 *     landing closes sessions rather than telling one something: undoing it
 *     is another matter (the journal keeps what it took for that);
 *   - where the message goes (targetOf): the session itself, or the topic's
 *     pilot for what was the pilot's to hear. A closed one is reopened first,
 *     from what the journal kept of its tab (its CLI session id and folder);
 *   - the message (messageOf), the user's correction under a quote of the
 *     decision; it is the user's message, sent as theirs;
 *   - stopping the session first, if it is at work and the user asks;
 *   - an event on the decision, so its dossier says it was redirected, to
 *     whom and how.
 */

'use strict';

const { t } = require('../i18n');

const READY_TIMEOUT_MS = 20000;
const STOP_TIMEOUT_MS = 10000;
const POLL_MS = 250;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const terminals = () => require('../state/terminals.state');
const TM = () => require('../ui/components/TerminalManager');
const isBusy = (td) => td?.status === 'working' || td?.status === 'loading';

/** Whether the agent's decision was applied: alone, or on the user's Confirm. */
function wasApplied(d) {
  return (d?.events || []).some((e) => e.event === 'handled' || ((e.event === 'unchanged' || e.event === 'changed') && e.by === 'confirm'));
}

/** Whether a decision can be redirected: applied, and it reached a conversation. */
function canRedirect(d) {
  if (!d || !wasApplied(d)) return false;
  const decision = d.proposal?.decision;
  if (d.kind === 'question' || d.kind === 'plan') return true;
  if (d.kind === 'pr') return decision === 'send';
  if (d.kind === 'report') return decision === 'pilot' || decision === 'ignore';
  if (d.kind === 'stalled') return decision === 'relay' || decision === 'result';
  return false;
}

/** Whether the message goes to the topic's pilot rather than the session itself. */
const toPilot = (d) => d.kind === 'report' || d.kind === 'stalled';

/**
 * Where the correction goes: the open tab, or the label of a closed one.
 * @param {Object} d a dossier
 * @param {{ labels?: Object, terminals?: Map }} [ctx]
 * @returns {{ tabId: string, name: string, termId: any|null, label: Object|null }|null}
 */
function targetOf(d, ctx = {}) {
  const all = ctx.terminals || terminals().terminalsState.get().terminals;
  const labels = ctx.labels || {};
  const openByTabId = (tabId) => {
    for (const [termId, td] of all || []) if (td?.tabId != null && String(td.tabId) === String(tabId)) return { termId, td };
    return null;
  };
  let tabId = d.tabId || null;
  // A stall's dossier is about the sessions that stopped: the message is for the topic's pilot.
  if (d.kind === 'stalled') {
    const topicId = d.proposal?.topicId || d.topic?.id || null;
    tabId = null;
    if (topicId) {
      for (const td of all?.values?.() || []) {
        if (td?.topic?.id === topicId && td.topicRole === 'pilot' && td.tabId) { tabId = String(td.tabId); break; }
      }
      if (!tabId) {
        const label = Object.values(labels).find((l) => l.topicId === topicId && l.topicRole === 'pilot');
        tabId = label?.tabId || null;
      }
    }
  }
  if (!tabId) return null;
  const label = labels[tabId] || null;
  // After a restart the tab has a new id: the one holding the same conversation is it.
  let open = openByTabId(tabId);
  if (!open && label?.cliSessionId) {
    for (const [termId, td] of all || []) if (td?.claudeSessionId === label.cliSessionId) { open = { termId, td }; break; }
  }
  if (open) return { tabId: String(tabId), name: open.td.name || label?.name || '', termId: open.termId, label };
  if (!label) return null;
  return { tabId: String(tabId), name: label.name || '', termId: null, label };
}

function agentOf(d) {
  return d.agentName || t(`autopilot.template.${d.template || 'navigator'}.name`);
}

/** What the agent decided, quoted for the session in the user's words. */
function decisionLines(d) {
  const p = d.proposal || {};
  if (d.kind === 'question') {
    return Object.entries(p.answers || {}).map(([question, answer]) => t('autopilot.redirect.msg.question', { question, answer }));
  }
  if (d.kind === 'plan') {
    return p.decision === 'revise'
      ? [t('autopilot.redirect.msg.planRevise', { feedback: p.feedback || '' })]
      : [t('autopilot.redirect.msg.planApprove', { subject: d.subject || '' })];
  }
  if (d.kind === 'pr') {
    const action = p.code ? t(`autopilot.mechanic.${p.code}`, { check: p.check || 'CI', base: p.base || 'main' }) : '';
    return [t('autopilot.redirect.msg.pr', { action, number: p.pr?.number ?? '' })];
  }
  if (d.kind === 'report') {
    if (p.decision === 'ignore') return [t('autopilot.redirect.msg.reportIgnore', { subject: d.subject || '' }), d.detail || ''].filter(Boolean);
    return [t('autopilot.redirect.msg.reportPilot', { subject: d.subject || '' })];
  }
  if (d.kind === 'stalled') {
    if (p.decision === 'result') return [t('autopilot.redirect.msg.result', { session: p.sessions?.[0] || '', line: p.line || '' })];
    return [t('autopilot.redirect.msg.relay', { topic: p.topic || d.topic?.name || '', sessions: (p.sessions || []).join(', ') })];
  }
  return [];
}

/**
 * The message sent: who decided what, then the user's correction, then, to a
 * session that acted on it, to undo what no longer holds.
 */
function messageOf(d, note) {
  const lines = [t('autopilot.redirect.msg.head', { agent: agentOf(d) }), ...decisionLines(d), '', t('autopilot.redirect.msg.instead', { note: String(note || '').trim() })];
  if (!toPilot(d)) lines.push(t('autopilot.redirect.msg.undo'));
  return lines.join('\n');
}

async function waitFor(check, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (check()) return true;
    await sleep(POLL_MS);
  }
  return check();
}

/** The project a closed session belongs to, from its label. */
function projectOfLabel(label) {
  const list = require('../state/projects.state').projectsState.get().projects || [];
  return list.find((p) => p.id === label.projectId) || list.find((p) => label.cwd && p.path === label.cwd) || null;
}

/**
 * Send the correction.
 * @param {Object} d the dossier
 * @param {{ note: string, interrupt?: boolean, labels?: Object }} opts
 * @returns {Promise<{ ok: boolean, name?: string, error?: string }>}
 */
async function redirect(d, { note, interrupt = true, labels = {} } = {}) {
  if (!canRedirect(d)) return { ok: false, error: t('autopilot.redirect.notApplied') };
  if (!String(note || '').trim()) return { ok: false, error: t('autopilot.redirect.empty') };
  const target = targetOf(d, { labels });
  if (!target) return { ok: false, error: t('autopilot.redirect.noTarget') };
  let termId = target.termId;
  let reopened = false;
  if (termId == null) {
    const label = target.label;
    const project = label?.cliSessionId ? projectOfLabel(label) : null;
    if (!project) return { ok: false, error: t('autopilot.redirect.cantReopen') };
    termId = await TM().resumeSession(project, label.cliSessionId, {
      mode: 'chat', background: true, name: label.name || null, nameCustom: !!label.name, cwd: label.cwd || null,
    });
    reopened = true;
    const ready = termId != null && await waitFor(() => !!terminals().getTerminal(termId)?.chatView, READY_TIMEOUT_MS);
    if (!ready) return { ok: false, error: t('autopilot.redirect.cantReopen') };
  }
  const td = terminals().getTerminal(termId);
  if (!td?.tabId) return { ok: false, error: t('autopilot.redirect.noTarget') };
  if (interrupt && isBusy(td)) {
    const sessionId = td.chatView?.getSessionId?.();
    if (sessionId) {
      window.electron_api?.chat?.interrupt?.({ sessionId });
      await waitFor(() => !isBusy(terminals().getTerminal(termId)), STOP_TIMEOUT_MS);
    }
  }
  const res = TM().sendToTab(td.tabId, messageOf(d, note), { background: true });
  if (!res?.ok) return { ok: false, error: res?.error || t('autopilot.redirect.noTarget') };
  try {
    await window.electron_api?.autopilot?.journalRedirected?.({ decisionId: d.id, note: String(note).trim(), target: td.name || target.name || '', tabId: String(td.tabId), reopened });
  } catch (e) {
    console.error('[Autopilot] could not write the correction in the journal:', e.message);
  }
  return { ok: true, name: td.name || target.name || '' };
}

module.exports = { canRedirect, wasApplied, targetOf, messageOf, redirect };
