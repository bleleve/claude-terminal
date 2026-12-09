/**
 * What a topic's sessions send up to its pilot.
 *
 * Any session of a topic that has a pilot can report to it with the
 * `pilot_report` tool, whether the pilot started it from a ticket or it was
 * relaunched, opened by hand, or moved into the topic later. Main holds the
 * call (main/services/PilotGuard.js) and asks here whether the tab is such a
 * member, since only the renderer knows the topics.
 *
 * Two kinds of report:
 *
 *   - **done**: the session's work landed (its pull request merged, deployed).
 *     It goes straight to the pilot as a message, so the pilot takes the
 *     topic's next step without waiting on the user: that is the handoff.
 *   - **found work** (a bug, a follow-up outside the session's own): it lands
 *     on the pilot's tab as a card
 *     (`termData.pilotReports`, ui/components/chat/pilotReports.js), and
 *     nothing goes further without the user: a ticket and a session of its
 *     own, a message to the pilot, or dismissed.
 *
 * A session outside any topic can still report, naming the topic it works
 * for (`topic`): the report goes to that topic's pilot. A relaunched session
 * often knows its pilot without having been filed in its topic.
 *
 * A report whose pilot left meanwhile stays on the session that made it, as a
 * card, where the user still meets it.
 *
 * Nothing goes into a pilot's conversation while it waits on the user (a
 * question, a plan, an action, a permission: `pendingPermission`). A message
 * sent then sat queued under the open prompt and reached Claude together with
 * the user's answer, so the session took up a report it had not asked for in
 * the middle of what it had asked. The message is held on its card instead
 * (`held`), and goes once the prompt is settled, as the Mechanic already waits
 * (AutopilotCrew `isBusy`). Held on the card, it is saved with the tab and
 * survives a restart.
 */

'use strict';

const { t } = require('../i18n');

const api = () => window.electron_api;
const TM = () => require('../ui/components/TerminalManager');
const terminals = () => require('../state/terminals.state');

const MAX_REPORTS = 20;
const keyOf = (ref) => String(ref || '').slice(String(ref || '').indexOf(':') + 1);

/**
 * Whether a tab is a session of a topic with a pilot (the pilot aside), and
 * which pilot. `ticketSession` when the pilot started it from a ticket.
 * Cards of kind `pr` (a ticket session's second pull request, refused until
 * that rule was lifted) can still be in saved tabs and are drawn as before.
 * @returns {{ pilotId: any, pilotTd: Object, ticket: string, ticketSession: boolean }|null}
 */
function childOf(id) {
  const { getTerminal } = terminals();
  const td = getTerminal(id);
  if (!td?.topic?.id || td.topicRole === 'pilot') return null;
  const pilotId = TM().pilotOf(td.topic.id);
  if (pilotId == null || String(pilotId) === String(id)) return null;
  const pilotTd = getTerminal(pilotId);
  return pilotTd ? { pilotId, pilotTd, ticket: keyOf(td.ticketRef), ticketSession: !!td.ticketRef } : null;
}

/**
 * The pilot of the open topic a session outside it names (case aside), or
 * null: none of that name, no pilot, or the session is that pilot.
 * @returns {{ pilotId: any, pilotTd: Object, ticket: string, ticketSession: false }|null}
 */
function pilotNamed(topicName, id) {
  const want = String(topicName || '').trim().toLowerCase();
  if (!want) return null;
  const topic = TM().listTopics?.().find(tp => tp.name.toLowerCase() === want);
  if (!topic) return null;
  const pilotId = TM().pilotOf(topic.id);
  if (pilotId == null || String(pilotId) === String(id)) return null;
  const pilotTd = terminals().getTerminal(pilotId);
  const td = terminals().getTerminal(id);
  return pilotTd ? { pilotId, pilotTd, ticket: keyOf(td?.ticketRef), ticketSession: false } : null;
}

/**
 * main's question, for the tab its stable id names: `{ ticket, pilot, ticketSession }`
 * or null. A session in a topic answers for its own; one outside any topic,
 * for the topic its report names.
 */
function answerFor(tabId, { topic = null } = {}) {
  const found = terminals().getTerminalByTabId(tabId);
  if (!found) return null;
  const child = childOf(found.id) || (found.data?.topic?.id ? null : pilotNamed(topic, found.id));
  return child ? { ticket: child.ticket, pilot: child.pilotTd.name || '', ticketSession: child.ticketSession } : null;
}

function save() {
  try { require('./TerminalSessionService').saveTerminalSessions(); } catch (e) { /* saved with the next change */ }
}

/** A tab whose session waits on the user: an open prompt nobody has answered. */
const waitsOnUser = (td) => !!td?.pendingPermission;

/**
 * A report from main, filed on the pilot of the session that made it.
 * @returns {{ targetId: any, entry: Object }|null}
 */
function deliver({ tabId, report } = {}) {
  const { getTerminalByTabId, getTerminal, updateTerminal } = terminals();
  const found = getTerminalByTabId(tabId);
  if (!found || !report) return null;
  const child = childOf(found.id) || (found.data?.topic?.id ? null : pilotNamed(report.topic, found.id));
  const targetId = child ? child.pilotId : found.id;
  const target = getTerminal(targetId);
  const from = found.data;
  const entry = {
    id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    at: Date.now(),
    kind: report.kind === 'pr' ? 'pr' : report.kind === 'done' ? 'done' : 'report',
    title: String(report.title || '').slice(0, 200),
    details: String(report.details || '').slice(0, 4000),
    head: String(report.head || '').slice(0, 200),
    prs: Array.isArray(report.prs) ? report.prs.slice(0, 5).map(String) : [],
    from: {
      tabId,
      name: from.name || '',
      ticket: keyOf(from.ticketRef),
      connectionId: from.ticketConnectionId || null,
      projectId: from.parentProjectId || from.project?.id || null,
    },
  };
  // The session says its own work is over: the Ground crew reads that beside
  // its tickets (AutopilotCrew.finishedBy). Its next turn drops the mark
  // (TerminalManager.updateTerminalStatus): work came back to it. A pilot
  // reports to nobody, so its own closing still goes by its tickets.
  if (entry.kind === 'done' && child) {
    updateTerminal(found.id, { doneReportAt: entry.at });
    save();
  }
  // The handoff: a session whose work landed tells its pilot, which carries
  // on with the topic at once (queued behind its turn if it is working), or
  // once the user has answered it (held on its card until then).
  if (entry.kind === 'done' && child && target?.tabId) {
    const held = waitsOnUser(target);
    const res = held ? null : TM().sendToTab(target.tabId, messageFor(entry), { background: true });
    if (held) {
      updateTerminal(targetId, { pilotReports: [...(target.pilotReports || []), { ...entry, held: true }].slice(-MAX_REPORTS) });
      save();
    }
    if (held || res?.ok) {
      try {
        require('../ui/components/Toast').showToast({
          type: 'info',
          title: t('pilotReports.toastDone', { session: entry.from.ticket || entry.from.name, pilot: target.name || '' }),
          message: entry.title || entry.details.split('\n')[0].slice(0, 120),
          action: t('pilotReports.show'),
          onAction: () => show(targetId),
        });
      } catch (e) { /* the pilot has the message all the same */ }
      return held ? { targetId, entry, held: true } : { targetId, entry, sent: true };
    }
  }
  updateTerminal(targetId, { pilotReports: [...(target?.pilotReports || []), entry].slice(-MAX_REPORTS) });
  save();
  prefetchTeam(entry);
  raise(targetId, entry);
  try {
    require('../ui/components/Toast').showToast({
      type: 'info',
      title: t(entry.kind === 'pr' ? 'pilotReports.toastPr' : 'pilotReports.toast', { session: entry.from.ticket || entry.from.name }),
      message: entry.title || entry.details.split('\n')[0].slice(0, 120),
      action: t('pilotReports.show'),
      onAction: () => show(targetId),
    });
  } catch (e) { /* the card is there all the same */ }
  return { targetId, entry };
}

/**
 * Bring the tab forward on its conversation: the cards sit above its
 * composer, which its Git or Tickets tab hides.
 */
function show(id) {
  TM().revealTab?.(id);
  // A tab id is a number or `chat-…`: escaping its quotes is enough (and CSS.escape is not in jsdom).
  document.querySelector(`.terminal-wrapper[data-id="${String(id).replace(/["\\]/g, '\\$&')}"] .chat-tab[data-tab="conversation"]`)?.click();
}

function reportsOf(id) {
  const list = terminals().getTerminal(id)?.pilotReports;
  return Array.isArray(list) ? list : [];
}

function find(id, reportId) {
  return reportsOf(id).find((r) => r.id === reportId) || null;
}

/**
 * Drop a report from a tab, dealt with or dismissed, and tell the Autopilot
 * what became of it: its Navigator may have proposed something else, and
 * that is how its accuracy is counted.
 * @param {'ticket'|'pilot'|'ignore'} [decision] what the user (or the agent) did with it
 */
function remove(id, reportId, decision = 'ignore') {
  if (!drop(id, reportId)) return false;
  settled(reportId, decision);
  return true;
}

/** Drop a report from a tab, saying nothing to the Autopilot. */
function drop(id, reportId) {
  const list = reportsOf(id);
  if (!list.some((r) => r.id === reportId)) return false;
  _teams.delete(reportId);
  terminals().updateTerminal(id, { pilotReports: list.filter((r) => r.id !== reportId) });
  save();
  return true;
}

function settled(reportId, decision) {
  try { api()?.autopilot?.reportSettled?.({ requestId: `report:${reportId}`, decision }); } catch (e) { /* no Autopilot */ }
}

/**
 * Hand a new report to the Autopilot: the Navigator, if it takes reports in
 * the pilot's project, proposes what becomes of it (or does it, in AUTO).
 */
function raise(id, entry) {
  const td = terminals().getTerminal(id);
  const projectId = td?.parentProjectId || td?.project?.id || null;
  if (!projectId || !td?.tabId) return;
  try {
    api()?.autopilot?.reportRaised?.({
      projectId,
      tabId: td.tabId,
      cwd: td.cwd || td.project?.path || null,
      canTicket: !!entry.from.connectionId,
      report: { id: entry.id, kind: entry.kind, title: entry.title, details: entry.details, head: entry.head, from: { name: entry.from.name, ticket: entry.from.ticket } },
    });
  } catch (e) { /* no Autopilot */ }
}

/** Do with a report what the Navigator decided, on Confirm or alone. */
async function applyDecision({ tabId, reportId, decision, by = null, agent = null, template = null } = {}) {
  const found = terminals().getTerminalByTabId(tabId);
  const entry = found ? find(found.id, reportId) : null;
  if (!entry) return false;
  // Done alone: the card goes, so say who did what with it.
  if (by === 'auto') {
    try {
      const name = agent || (template ? t(`autopilot.template.${template}.name`) : t('autopilot.agent'));
      require('../ui/components/Toast').showToast({ type: 'info', title: t('pilotReports.doneAlone', { agent: name, action: t(`autopilot.proposal.report.${decision}`) }), message: entry.title || entry.details.split('\n')[0].slice(0, 120) });
    } catch (e) { /* no toast host */ }
  }
  try {
    if (decision === 'pilot') return sendToPilot(found.id, reportId);
    if (decision === 'ignore') return remove(found.id, reportId, 'ignore');
    if (decision === 'ticket') {
      const res = await openSession(found.id, reportId);
      // Confirmed: the card goes and the tab opens in the background, so say
      // which ticket it was. Alone, the toast above already said it.
      if (res && by !== 'auto') {
        try { require('../ui/components/Toast').showToast({ type: 'success', message: t('pilotReports.opened', { key: res.issue?.key || '' }) }); } catch (e) { /* no toast host */ }
      }
      return !!res;
    }
  } catch (err) {
    try { require('../ui/components/Toast').showToast({ type: 'error', message: t('pilotReports.failed', { error: err.message }) }); } catch (e) { /* no toast host */ }
  }
  return false;
}

/** What the pilot is told when the user hands it a report. In English, like every prompt the app writes. */
function messageFor(entry) {
  const who = entry.from.ticket && entry.from.name && !entry.from.name.startsWith(entry.from.ticket)
    ? `"${entry.from.name}" (${entry.from.ticket})`
    : `"${entry.from.name || entry.from.ticket}"`;
  if (entry.kind === 'done') {
    const lines = [`The session ${who} of this topic reports that its work landed. Its report, as it wrote it:`];
    if (entry.title) lines.push('', `**${entry.title}**`);
    if (entry.details) lines.push('', entry.details);
    // Sent without the user: the pilot carries on with the plan it holds, and
    // what is the user's call stays the user's.
    lines.push('', 'Take it from here: check it against the topic\'s plan and start what comes next. If the next step needs the user\'s decision, ask them rather than guess.');
    return lines.join('\n');
  }
  const lines = [entry.kind === 'pr'
    ? `The ticket session ${who} tried to open a second pull request, which a ticket session may not do. It was refused and sent here.`
    : `The session ${who} found work outside its own and reported it here instead of doing it.`];
  if (entry.title) lines.push('', `**${entry.title}**`);
  if (entry.details) lines.push('', entry.details);
  if (entry.head) lines.push('', `Its changes may already be on the branch \`${entry.head}\`.`);
  // The user handed it over from the card: Claude proposes, the user decides.
  lines.push('', 'Ask the user what to do with it before doing anything: a ticket and a session of its own, another session\'s ticket, or nothing.');
  return lines.join('\n');
}

/**
 * Hand a report to Claude in the pilot's conversation (queued if it is
 * working), which asks the user what to do. While the pilot waits on the user
 * the report is held on its card and goes once the prompt is settled
 * (releaseHeld); the decision is taken all the same, and said so to the
 * Autopilot at once.
 */
function sendToPilot(id, reportId) {
  const entry = find(id, reportId);
  const td = terminals().getTerminal(id);
  if (!entry || !td?.tabId) throw new Error(t('pilotReports.gone'));
  if (entry.held) return true;
  if (waitsOnUser(td)) {
    terminals().updateTerminal(id, { pilotReports: reportsOf(id).map((r) => (r.id === reportId ? { ...r, held: true } : r)) });
    save();
    settled(reportId, 'pilot');
    return true;
  }
  const res = TM().sendToTab(td.tabId, messageFor(entry));
  if (!res?.ok) throw new Error(res?.error || t('pilotReports.gone'));
  remove(id, reportId, 'pilot');
  return true;
}

let releasing = false;

/**
 * Send the held reports of every pilot that no longer waits on the user, as
 * one message in the order they came: a second send into a chat tab while
 * its composer is still busy with the first is dropped without a word
 * (ChatView `sendLock`), and sendToTab answers ok all the same. In the
 * background: the user may be anywhere by then. A send that fails (the chat
 * view not mounted yet, after a restart) leaves them held for the next change
 * of the tabs.
 */
function releaseHeld() {
  if (releasing) return;
  releasing = true;
  try {
    for (const [id, td] of terminals().terminalsState.get().terminals) {
      if (!td?.tabId || waitsOnUser(td)) continue;
      const held = reportsOf(id).filter((r) => r.held);
      if (!held.length) continue;
      const res = TM().sendToTab(td.tabId, held.map(messageFor).join('\n\n---\n\n'), { background: true });
      if (!res?.ok) continue;
      for (const entry of held) drop(id, entry.id);
    }
  } catch (e) {
    console.error('[PilotReports] sending held reports failed:', e);
  } finally {
    releasing = false;
  }
}

/**
 * Where the new ticket goes: the container (a Linear team) of the ticket the
 * reporting session works on. What it found is an offshoot of that ticket,
 * so its team is the answer; the user is not asked, and the tracker's first
 * team is never taken for it. Null when the session has no ticket or its
 * ticket no container: the adapter then takes its only one, or refuses
 * rather than guess between several.
 */
async function containerOf(entry) {
  if (!entry.from.ticket) return null;
  const res = await api().issueTrackers.getIssue(entry.from.connectionId, entry.from.ticket);
  if (!res?.ok) throw new Error(t('ticketSessions.unreadable', { key: entry.from.ticket }));
  return res.issue?.container?.id || null;
}

// The team of each card's reporting ticket, asked for as the card lands: the
// Navigator thinks for a while before it proposes, so by the user's click the
// answer is in, and the click no longer waits on that round trip first.
const _teams = new Map(); // report id -> Promise<containerId|null>

function prefetchTeam(entry) {
  if (!entry.from.connectionId || !entry.from.ticket) return;
  const early = containerOf(entry);
  early.catch(() => { /* asked again on the click */ });
  _teams.set(entry.id, early);
}

/** The team read as the card landed, or read now when that failed or never ran (a card restored from a saved tab). */
async function teamFor(entry) {
  const early = _teams.get(entry.id);
  if (early) {
    try { return await early; } catch (e) { /* asked again below */ }
  }
  return containerOf(entry);
}

// Reports being turned into a ticket and a session, and the step each is at:
// what the card shows meanwhile, since the whole run takes seconds (the
// tracker twice, then `git worktree add`, which checks out every file).
const _busy = new Map(); // report id -> 'ticket' | 'worktree' | 'session'
const _busyListeners = new Set();

function setStep(reportId, step) {
  if (step) _busy.set(reportId, step);
  else _busy.delete(reportId);
  for (const fn of _busyListeners) {
    try { fn(); } catch (e) { console.error('[PilotReports] busy listener failed:', e); }
  }
}

/** The step a report's ticket and session are at, or null when nothing runs for it. */
function stepOf(reportId) {
  return _busy.get(reportId) || null;
}

/** Called whenever a report starts, moves on or stops being worked on. Returns the unsubscribe. */
function onBusyChange(fn) {
  _busyListeners.add(fn);
  return () => _busyListeners.delete(fn);
}

/**
 * A ticket for the report, in the reporting session's tracker and its
 * ticket's team, and a session on it in the topic, sent its brief at once.
 * Null when one is already being made for it: a second click, from the card
 * or the Navigator's Confirm, would make a second ticket.
 */
async function openSession(id, reportId) {
  if (_busy.has(reportId)) return null;
  const entry = find(id, reportId);
  const td = terminals().getTerminal(id);
  if (!entry || !td) throw new Error(t('pilotReports.gone'));
  if (!entry.from.connectionId) throw new Error(t('pilotReports.noTracker'));
  setStep(reportId, 'ticket');
  try {
    const containerId = await teamFor(entry);
    const title = entry.title || entry.details.split('\n')[0].slice(0, 120) || `Follow-up of ${entry.from.ticket}`;
    const description = [
      entry.details,
      entry.head ? `Changes may already be on the branch \`${entry.head}\`.` : '',
      entry.from.ticket ? `Found by the session working on ${entry.from.ticket}.` : '',
    ].filter(Boolean).join('\n\n');
    const created = await api().issueTrackers.createIssue(entry.from.connectionId, { title, description, containerId });
    if (!created?.ok) throw new Error(created?.error || t('pilotReports.createFailed'));
    const project = require('../state/projects.state').getProject(entry.from.projectId)
      || require('../state/projects.state').getProject(td.parentProjectId || td.project?.id)
      || td.project;
    const launched = await require('./TicketSessions').launch({
      project,
      topic: td.topic || null,
      connectionId: entry.from.connectionId,
      ref: created.issue.ref,
      issue: created.issue,
      onStep: (step) => setStep(reportId, step),
    });
    remove(id, reportId, 'ticket');
    return { issue: created.issue, ...launched };
  } finally {
    setStep(reportId, null);
  }
}

let _wired = false;
let _unsubscribe = null;

/** Answer main's questions and take its reports. */
function init() {
  const chat = api()?.chat;
  if (_wired || !chat?.onPilotChildQuery || !chat.onPilotReport) return;
  _wired = true;
  chat.onPilotChildQuery(({ requestId, tabId, topic } = {}) => {
    let child = null;
    try { child = answerFor(tabId, { topic }); } catch (e) { console.error('[PilotReports] child query failed:', e); }
    chat.answerPilotChild({ requestId, child });
  });
  chat.onPilotReport((data) => {
    try { deliver(data); } catch (e) { console.error('[PilotReports] delivery failed:', e); }
  });
  // What the Navigator decided for a report, on the user's Confirm or alone.
  api()?.autopilot?.onApplyReport?.((data) => { applyDecision(data); });
  // A pilot's prompt settled: what was held for it goes.
  _unsubscribe = terminals().terminalsState.subscribe(releaseHeld);
}

function _reset() {
  _wired = false;
  _teams.clear();
  _busy.clear();
  _unsubscribe?.();
  _unsubscribe = null;
}

module.exports = {
  init, childOf, answerFor, deliver, show, reportsOf, remove, raise, applyDecision, messageFor, sendToPilot, releaseHeld, openSession, stepOf, onBusyChange,
  _reset,
};
