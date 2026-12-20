/**
 * What a topic's sessions send up to its pilot.
 *
 * Any session of a topic that has a pilot can report to it with the
 * `pilot_report` tool, whether the pilot started it from a ticket or it was
 * relaunched, opened by hand, or moved into the topic later. Main holds the
 * call (main/services/PilotGuard.js) and asks here whether the tab is such a
 * member, since only the renderer knows the topics.
 *
 * Three kinds of report:
 *
 *   - **done**: the session's work landed (its pull request merged, deployed).
 *     It goes straight to the pilot as a message, so the pilot takes the
 *     topic's next step without waiting on the user: that is the handoff.
 *   - **ready**: the session's part is ready but has not landed, and waits on
 *     the pilot (a pull request open and green, that its brief leaves for the
 *     pilot to review or merge). Straight to the pilot as well. Without it a
 *     session told "do not merge" had no report that fit, ended its turn on a
 *     summary the pilot never reads, and both waited on the other.
 *   - **question**: a decision for the user that changes the topic's plan or
 *     another session's work, which the session's work waits on. It goes
 *     straight to the pilot too, which puts it to the user and relays the
 *     answer: the user answers it once, in the pilot. The session does not
 *     ask it as well (main/services/PilotGuard.js). A question about the
 *     session's own ticket is asked in the session instead: each report costs
 *     the pilot a turn, and a relayed question two.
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
 * A session opened by another session of its topic, not its pilot, has a
 * sub-pilot (terminal/topics.js leadOf): the session that briefed it hears
 * when its work lands or waits on it, done and ready, and the topic's pilot
 * never heard of that work. Only those two (reportsToLead, TO_LEAD): its
 * questions and the work it finds still go to the topic's pilot, which holds
 * the plan and where the user decides about found work, so a question about
 * the plan does not stop at a session that cannot answer it. Once the topic's
 * pilot gives the session work of its own, the end of it goes to the topic's
 * pilot too (`yielded`, topics.js ledByAfterMessage). Its sub-pilot is still
 * told then (tellLead): any message from the topic's pilot yields, an
 * acknowledgement or a "stand by" as much as a brief, since telling them apart
 * would be a guess on the pilot's wording, and a sub-pilot that heard nothing
 * waited on its session for good and never reported its own part. A
 * sub-pilot that closed or left the topic hands its sessions back to the
 * topic's pilot. What a
 * sub-pilot is sent says it is one (`toLead`, messageFor): the topic's plan
 * is not its to hold.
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
const { formatReport } = require('../ui/components/chat/relayedReports');
const { makeHold } = require('../ui/components/terminal/sessionHold');
const { reportsToLead, leadOf } = require('../ui/components/terminal/topics');

const api = () => window.electron_api;
const TM = () => require('../ui/components/TerminalManager');
const terminals = () => require('../state/terminals.state');

const MAX_REPORTS = 20;

/**
 * The kinds a session's sub-pilot hears instead of the topic's pilot: its
 * work landed or waits on it. A question about the plan and found work go to
 * the topic's pilot whatever the session's lead.
 */
const TO_LEAD = new Set(['done', 'ready']);

/**
 * How much of a report's details reach the pilot. A done report says what
 * landed and what it unblocks; its proof (checks, review rounds, run ids)
 * stays in the session that made it, which the pilot can read if it needs
 * to. Every character sent is re-read on each of the pilot's turns after.
 */
const MAX_DONE_DETAILS = 600;
const MAX_DETAILS = 4000;

const cut = (s, n) => {
  const text = String(s || '').trim();
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

/**
 * A tab's cards with one more, the oldest dropped past MAX_REPORTS. Never a
 * held one, nor the new one: a held card is a done or a question the pilot
 * has not been sent yet, and dropping it lost it for good (a question's
 * session then waited on an answer nobody would send).
 */
function withReport(list, entry) {
  const next = [...(Array.isArray(list) ? list : []), entry];
  let over = next.length - MAX_REPORTS;
  return over > 0 ? next.filter((r, i) => r.held || i === next.length - 1 || over-- <= 0) : next;
}

const keyOf = (ref) => String(ref || '').slice(String(ref || '').indexOf(':') + 1);

/**
 * Whether a tab is a session of a topic with a pilot (the pilot aside), and
 * which pilot. `ticketSession` when the pilot started it from a ticket.
 * Cards of kind `pr` (a ticket session's second pull request, refused until
 * that rule was lifted) can still be in saved tabs and are drawn as before.
 *
 * A session another session of its topic opened tells that one, its lead
 * (terminal/topics.js reportsToLead), when its work lands or waits on it: a
 * report of `kind` done or ready. Anything else goes to the topic's pilot.
 * Without a kind, the one that would hear its done report.
 * @param {any} id
 * @param {{ kind?: string|null }} [opts]
 * @returns {{ pilotId: any, pilotTd: Object, ticket: string, ticketSession: boolean }|null}
 */
function childOf(id, { kind = null } = {}) {
  const { getTerminal } = terminals();
  const td = getTerminal(id);
  if (!td?.topic?.id || td.topicRole === 'pilot') return null;
  const leadId = kind == null || TO_LEAD.has(kind) ? reportsToLead(terminals().terminalsState.get().terminals, id) : null;
  const pilotId = leadId ?? TM().pilotOf(td.topic.id);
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
 * Whether something will wake a session that ends its turn: a prompt open, a
 * background task, a dated wait, a scheduled job, a hold, a session it handed
 * work to still at work. The same list the Navigator reads a rest by
 * (PilotStalls.stillFor).
 */
function wakesItself(td) {
  return !!td?.pendingPermission
    || td?.backgroundTasks > 0
    || !!td?.wait
    || (Array.isArray(td?.crons) && td.crons.length > 0)
    || !!td?.onHold
    || require('./PilotStalls').helperAtWork(td);
}

/**
 * main's question, for the tab its stable id names: `{ ticket, pilot,
 * pilotTab, ticketSession }` or null. A session in a topic answers for its
 * own; one outside any topic, for the topic its report names. `pilotTab`, the
 * tab id of the pilot its report of `kind` goes to, lets main tell when the
 * one a session waits on is gone (main/services/PilotGuard.js).
 *
 * A session of the topic also says whether it owes its pilot a word
 * (`owes`: the pilot gave it work it has not reported on, PilotStalls) and
 * whether something will wake it (`woken`): main's Stop hook sends a turn
 * that ends owing that word back once, to report (UserWaitGuard).
 */
function answerFor(tabId, { topic = null, kind = null } = {}) {
  const found = terminals().getTerminalByTabId(tabId);
  if (!found) return null;
  // Which pilot hears it depends on its kind: the tool names that one.
  const own = childOf(found.id, { kind });
  const child = own || (found.data?.topic?.id ? null : pilotNamed(topic, found.id));
  if (!child) return null;
  const td = found.data;
  return {
    ticket: child.ticket,
    pilot: child.pilotTd.name || '',
    ...(child.pilotTd.tabId ? { pilotTab: child.pilotTd.tabId } : {}),
    ticketSession: child.ticketSession,
    ...(own && td?.owesPilotSince ? { owes: true } : {}),
    ...(own && wakesItself(td) ? { woken: true } : {}),
  };
}

function save() {
  try { require('./TerminalSessionService').saveTerminalSessions(); } catch (e) { /* saved with the next change */ }
}

/** A tab whose session waits on the user: an open prompt nobody has answered. */
const waitsOnUser = (td) => !!td?.pendingPermission;

/**
 * A done, ready or question entry into a pilot's conversation: sent at once
 * (queued behind its turn if it is working), or held on its card while it
 * waits on the user (releaseHeld sends it then). 'sent', 'held', or null
 * when its chat could not take it (gone since, or not mounted yet).
 */
function sendStraight(targetId, target, entry) {
  if (waitsOnUser(target)) {
    terminals().updateTerminal(targetId, { pilotReports: withReport(target.pilotReports, { ...entry, held: true }) });
    save();
    return 'held';
  }
  const res = TM().sendToTab(target.tabId, messageFor(entry), { background: true });
  return res?.ok ? 'sent' : null;
}

/**
 * A session's done or ready that went to the topic's pilot because the pilot
 * wrote to it after its sub-pilot (`yielded`, topics.js ledByAfterMessage):
 * its sub-pilot, still open and leading it, hears it too. The rule is
 * structural, not a reading of what the pilot wrote: the sub-pilot briefed
 * the session and waits on it, so whoever else hears its end, it does as
 * well. Before this, a pilot's "stand by" took the session away from its
 * sub-pilot, which was never told, rested with its session's work unheard
 * of, and never reported its own part. Told as a copy (`reportedTo`,
 * messageFor): the topic's pilot takes the next step, the sub-pilot only
 * checks it against its brief. No toast: the user was told once, about the
 * report itself.
 */
function tellLead(found, targetId, entry) {
  if (!TO_LEAD.has(entry.kind)) return;
  const { getTerminal, updateTerminal, terminalsState } = terminals();
  const leadId = leadOf(terminalsState.get().terminals, found.id);
  if (leadId == null || String(leadId) === String(targetId)) return;
  const lead = getTerminal(leadId);
  if (!lead?.tabId) return;
  const copy = {
    ...entry,
    id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    toLead: true,
    reportedTo: getTerminal(targetId)?.name || '',
  };
  // Its chat not mounted yet: a card, as for any report that could not go.
  if (!sendStraight(leadId, lead, copy)) {
    updateTerminal(leadId, { pilotReports: withReport(lead.pilotReports, copy) });
    save();
  }
}

/**
 * A report from main, filed on the pilot of the session that made it.
 * @returns {{ targetId: any, entry: Object }|null}
 */
function deliver({ tabId, report } = {}) {
  const { getTerminalByTabId, getTerminal, updateTerminal } = terminals();
  const found = getTerminalByTabId(tabId);
  if (!found || !report) return null;
  const kind = ['pr', 'done', 'ready', 'question'].includes(report.kind) ? report.kind : 'report';
  const child = childOf(found.id, { kind }) || (found.data?.topic?.id ? null : pilotNamed(report.topic, found.id));
  const targetId = child ? child.pilotId : found.id;
  const target = getTerminal(targetId);
  const from = found.data;
  const entry = {
    id: `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    at: Date.now(),
    kind,
    title: String(report.title || '').slice(0, 200),
    details: cut(report.details, kind === 'done' || kind === 'ready' ? MAX_DONE_DETAILS : MAX_DETAILS),
    head: String(report.head || '').slice(0, 200),
    prs: Array.isArray(report.prs) ? report.prs.slice(0, 5).map((p) => String(p).slice(0, 300)) : [],
    proof: String(report.proof || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    from: {
      tabId,
      name: from.name || '',
      ticket: keyOf(from.ticketRef),
      connectionId: from.ticketConnectionId || null,
      projectId: from.parentProjectId || from.project?.id || null,
    },
    // Sent to the session's sub-pilot, not to the topic's pilot: told as such.
    ...(child && target?.topicRole !== 'pilot' ? { toLead: true } : {}),
  };
  // The session says its own work is over: the Ground crew reads that beside
  // its tickets (AutopilotCrew.finishedBy). Its next turn drops the mark
  // (TerminalManager.updateTerminalStatus): work came back to it. A pilot
  // reports to nobody, so its own closing still goes by its tickets.
  if (entry.kind === 'done' && child) {
    updateTerminal(found.id, { doneReportAt: entry.at });
    save();
  }
  // A question sent up: the session waits for the pilot's answer, however the
  // pilot gets it (a message, or a card when it cannot take one now). Its tab
  // says so until a message reaches it, or it looks dead meanwhile
  // (terminal/sessionHold.js).
  if (entry.kind === 'question' && child && target) {
    updateTerminal(found.id, { onHold: makeHold({ kind: 'question', reason: entry.title, by: target.tabId || null, bySession: target.claudeSessionId || null, byName: target.name || '', at: entry.at }) });
    save();
  }
  // The handoff: a session whose work landed tells its pilot, which carries
  // on with the topic at once (queued behind its turn if it is working), or
  // once the user has answered it (held on its card until then). Work ready
  // and a question go the same way: the pilot acts on them, and nobody needs
  // to triage them first.
  const straight = entry.kind === 'done' || entry.kind === 'ready' || entry.kind === 'question';
  // The session gave its pilot the word it owed: the Navigator no longer
  // reads its rest as a stall (services/PilotStalls.js).
  if (straight && child) require('./PilotStalls').answered(found.id);
  // Its pilot has what it did in this turn: a result left unread when it
  // rests does not hold its closing for the user (AutopilotCrew). Its next
  // turn drops the mark, like doneReportAt.
  // Ready, it also keeps the pull requests it waits on: a review's, or its
  // own that its pilot merges. Nobody tells it when they land, so the Ground
  // crew reads them (AutopilotCrew.finishedBy). Dropped with the mark.
  if ((entry.kind === 'done' || entry.kind === 'ready') && child) {
    updateTerminal(found.id, { reportedAt: entry.at, readyPrs: entry.kind === 'ready' && entry.prs.length ? entry.prs : null });
    save();
  }
  if (straight && child && target?.tabId) {
    const res = sendStraight(targetId, target, entry);
    if (res) {
      tellLead(found, targetId, entry);
      try {
        require('../ui/components/Toast').showToast({
          type: 'info',
          title: t(entry.kind === 'question' ? 'pilotReports.toastQuestion' : entry.kind === 'ready' ? 'pilotReports.toastReady' : 'pilotReports.toastDone', { session: entry.from.ticket || entry.from.name, pilot: target.name || '' }),
          message: entry.title || entry.details.split('\n')[0].slice(0, 120),
          action: t('pilotReports.show'),
          onAction: () => show(targetId),
        });
      } catch (e) { /* the pilot has the message all the same */ }
      return { targetId, entry, [res]: true };
    }
  }
  updateTerminal(targetId, { pilotReports: withReport(target?.pilotReports, entry) });
  save();
  // A done or ready its pilot could not take now still reaches its sub-pilot.
  if (straight && child) tellLead(found, targetId, entry);
  ask(entry);
  // A question has nothing to triage: whether it becomes a ticket is not
  // what it asks, and only the user answers it. Its card hands it to Claude.
  if (entry.kind !== 'question') raise(targetId, entry);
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
function remove(id, reportId, decision = 'ignore', effects = null) {
  if (!drop(id, reportId)) return false;
  settled(reportId, decision, effects);
  return true;
}

/** Drop a report from a tab, saying nothing to the Autopilot. */
function drop(id, reportId) {
  const list = reportsOf(id);
  if (!list.some((r) => r.id === reportId)) return false;
  _targets.delete(reportId);
  terminals().updateTerminal(id, { pilotReports: list.filter((r) => r.id !== reportId) });
  save();
  return true;
}

/** `effects`: what the decision changed (a ticket filed, its session and worktree), for the journal. */
function settled(reportId, decision, effects = null) {
  try { api()?.autopilot?.reportSettled?.({ requestId: `report:${reportId}`, decision, ...(effects ? { effects } : {}) }); } catch (e) { /* no Autopilot */ }
}

/**
 * Hand a new report to the Autopilot: the Navigator, if it takes reports in
 * the pilot's project, proposes what becomes of it (or does it, in AUTO).
 * It may propose a ticket only when one can be filed without asking the user
 * anything: a tracker to file it in, and the team it goes in. Its Confirm
 * would otherwise meet a tracker that refuses to guess between several.
 */
async function raise(id, entry) {
  const td = terminals().getTerminal(id);
  const projectId = td?.parentProjectId || td?.project?.id || null;
  if (!projectId || !td?.tabId) return;
  let canTicket = false;
  try {
    const target = await ask(entry).promise;
    canTicket = !!target && !target.containers;
  } catch (e) { /* the tracker could not be asked: the card still offers it */ }
  try {
    api()?.autopilot?.reportRaised?.({
      projectId,
      tabId: td.tabId,
      cwd: td.cwd || td.project?.path || null,
      canTicket,
      // `from.tabId`: the session that raised it, whose Timeline shows the decision too.
      report: { id: entry.id, kind: entry.kind, title: entry.title, details: entry.details, head: entry.head, from: { name: entry.from.name, ticket: entry.from.ticket, tabId: entry.from.tabId || null } },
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

/**
 * What the pilot is told about a report, in English like every prompt the
 * app writes, and short (chat/relayedReports.js): what it acts on, and one
 * line on what to do with it. `ticket`: whether the app can file a ticket for
 * it; without, the pilot is not told to offer one the user cannot have.
 */
function messageFor(entry, { ticket = true } = {}) {
  const from = entry.from.ticket && entry.from.name && !entry.from.name.startsWith(entry.from.ticket)
    ? `${entry.from.name} (${entry.from.ticket})`
    : (entry.from.name || entry.from.ticket);
  const lines = [];
  if (entry.prs?.length) lines.push(`PR: ${entry.prs.join(' ')}`);
  if (entry.proof) lines.push(`Proof: ${entry.proof}`);
  if (entry.details) lines.push(entry.details);
  if (entry.head) lines.push(`Branch: \`${entry.head}\`, which may already hold its changes.`);
  const elsewhere = entry.toLead && entry.reportedTo != null;
  const pilotName = entry.reportedTo ? ` (${entry.reportedTo})` : '';
  if (entry.kind === 'done' && elsewhere) {
    // A copy: the topic's pilot heard it first and takes the topic's next
    // step (tellLead). The sub-pilot is not to start that step a second time.
    lines.push(`It reported this to the topic's pilot${pilotName}, which gave it work after your brief and takes the next step. Check it against the brief you gave it, and report your own part to your pilot once it is all in. Its full account (checks, review, logs) stays in its tab.`);
  } else if (entry.kind === 'ready' && elsewhere) {
    lines.push(`It waits on the topic's pilot${pilotName}, which gave it work after your brief and takes it from there: do not review, merge or send it its next step yourself. Check it against the brief you gave it, and report your own part to your pilot once it is all in. Its full account stays in its tab.`);
  } else if (entry.kind === 'done' && entry.toLead) {
    // To the session that briefed it, which holds no plan of the topic's: it
    // carries on with its own part, and reports that to its own pilot.
    lines.push('Check it against the brief you gave it and send it its next step if it has one; report your own part to your pilot once it is all in. Its full account (checks, review, logs) stays in its tab.');
  } else if (entry.kind === 'ready' && entry.toLead) {
    lines.push('It waits on you: review or merge it if your own brief gives you that, else report it to your pilot with pilot_report, then send it its next step with tab_send. Its full account stays in its tab.');
  } else if (entry.kind === 'done') {
    // Sent without the user: the pilot carries on with the plan it holds, and
    // what is the user's call stays the user's.
    lines.push('Check it against the topic\'s plan and start what comes next; ask the user only what is theirs to decide. Its full account (checks, review, logs) stays in its tab.');
  } else if (entry.kind === 'ready') {
    // Ready but not landed: the session waits on the pilot, which is the one
    // to move. Said in a line, so it does not wait in turn.
    lines.push('It waits on you: review or merge it if the topic\'s plan gives you that, or tell the user it waits on them, then send it its next step with tab_send. Its full account stays in its tab.');
  } else if (entry.kind === 'question') {
    // The session was told not to ask it itself (PilotGuard): if the answer
    // never reaches it, it waits for nothing.
    lines.push('Put it to the user with AskUserQuestion, keeping the session\'s recommendation, then send their answer to its tab with tab_send, in a line or two, and change the plan if the answer does. The session waits for your message and does not ask itself.');
  } else if (entry.filed) {
    // Its ticket exists already (its session failed to open): a second one
    // filed by the pilot would be a duplicate in the tracker.
    lines.push(`Found outside its own work, and not done there. It is filed already, as ticket ${entry.filed.key}, but its session did not open. Ask the user what becomes of it before acting: a session of its own on ${entry.filed.key}, another session's work, or nothing. Do not file another ticket for it.`);
  } else {
    // The user handed it over from the card: Claude proposes, the user decides.
    lines.push(`${entry.kind === 'pr' ? 'A ticket session may not open a second pull request: this one was refused and sent here.' : 'Found outside its own work, and not done there.'} ${ticket
      ? 'Ask the user what becomes of it before acting: a ticket and a session of its own, another session\'s ticket, or nothing.'
      : 'Ask the user what becomes of it before acting: a session of its own, another session\'s work, or nothing. The app has no ticket tracker to file it in: if the user wants a ticket, use your own tracker tools if you have any.'}`);
  }
  return formatReport({ kind: entry.kind, from, tab: entry.from.tabId, title: entry.title, lines });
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
  const res = TM().sendToTab(td.tabId, messageFor(entry, { ticket: offersTicket(entry) }));
  if (!res?.ok) throw new Error(res?.error || t('pilotReports.gone'));
  remove(id, reportId, 'pilot');
  return true;
}

let releasing = false;

/**
 * Send the held reports of every pilot that no longer waits on the user, as
 * one message in the order they came: one turn of the pilot for all of them,
 * rather than one each. In the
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
      const res = TM().sendToTab(td.tabId, held.map((entry) => messageFor(entry, { ticket: offersTicket(entry) })).join('\n\n'), { background: true });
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
 * The container (a Linear team) of the ticket the reporting session works
 * on. What it found is an offshoot of that ticket, so its team is the answer;
 * the user is not asked, and the tracker's first team is never taken for it.
 * Null when the session has no ticket or its ticket no container.
 */
async function containerOf(entry) {
  if (!entry.from.ticket) return null;
  const res = await api().issueTrackers.getIssue(entry.from.connectionId, entry.from.ticket);
  if (!res?.ok) throw new Error(t('ticketSessions.unreadable', { key: entry.from.ticket }));
  return res.issue?.container?.id || null;
}

/**
 * The tracker a report's ticket goes in: the reporting session's own while it
 * is still connected, otherwise the only connected tracker that can file
 * tickets. None with several: a session without a ticket says nothing about
 * which workspace its finding belongs to, and the first one listed would be a
 * guess. A session opened by hand, relaunched or moved into the topic counts
 * like one the pilot started from a ticket: what it found can become a ticket
 * all the same.
 * @returns {Promise<{ connectionId: string|null, reason?: 'none'|'several' }>}
 */
async function connectionFor(entry) {
  const trackers = api()?.issueTrackers;
  if (!trackers?.connections || !trackers.providers) return { connectionId: null, reason: 'none' };
  const [conns, provs] = await Promise.all([trackers.connections(), trackers.providers()]);
  if (!conns?.ok) throw new Error(conns?.error || t('pilotReports.noTracker'));
  if (!provs?.ok) throw new Error(provs?.error || t('pilotReports.noTracker'));
  const canCreate = new Set((provs.providers || []).filter((p) => p.capabilities?.write?.includes('create')).map((p) => p.id));
  const usable = (conns.connections || []).filter((c) => c.available && canCreate.has(c.provider));
  if (entry.from.connectionId && usable.some((c) => c.id === entry.from.connectionId)) return { connectionId: entry.from.connectionId };
  if (usable.length === 1) return { connectionId: usable[0].id };
  return { connectionId: null, reason: usable.length ? 'several' : 'none' };
}

/**
 * Where a report's ticket would go: `{ connectionId, containerId }`, or
 * `{ connectionId, containers }` when the tracker has several and nothing
 * says which (the user picks one on the card), or null when the app has no
 * tracker to file it in. The reporting ticket's team is read alongside the
 * connections, so a ticket session's card does not wait on one then the other.
 */
async function resolveTarget(entry, state) {
  const early = entry.from.connectionId && entry.from.ticket ? containerOf(entry) : null;
  early?.catch(() => { /* surfaces below when that tracker is the one, ignored otherwise */ });
  const { connectionId, reason } = await connectionFor(entry);
  state.connectionId = connectionId;
  state.reason = reason || null;
  notify();
  if (!connectionId) return null;
  if (early && connectionId === entry.from.connectionId) {
    const team = await early;
    if (team) return { connectionId, containerId: team };
  }
  const res = await api().issueTrackers.metadata(connectionId);
  if (!res?.ok) throw new Error(res?.error || t('pilotReports.createFailed'));
  const containers = Array.isArray(res.metadata?.containers) ? res.metadata.containers : [];
  // None listed: the tracker has no such thing, and the adapter files it where its tickets go.
  if (containers.length > 1) return { connectionId, containers };
  return { connectionId, containerId: containers[0]?.id || null };
}

// What each card's "New ticket and session" would do, asked once per card:
// as it lands, or as it is first drawn (a card restored from a saved tab).
// The Navigator thinks for a while before it proposes, so by the user's
// click the answer is in, and the click no longer waits on the tracker.
// A question that failed is asked again on the next click.
const _targets = new Map(); // report id -> { connectionId, reason, promise }

function ask(entry) {
  let state = _targets.get(entry.id);
  if (!state) {
    state = { connectionId: undefined, reason: null, promise: null };
    _targets.set(entry.id, state);
  }
  if (!state.promise) {
    const promise = resolveTarget(entry, state);
    state.promise = promise;
    promise.catch(() => { if (state.promise === promise) state.promise = null; });
  }
  return state;
}

/**
 * The answer, asked again once when the question already in flight fails: a
 * read that failed as the card landed is not the answer, and "no team" taken
 * from it would file the ticket wherever the adapter puts it.
 */
async function settledTarget(entry) {
  try { return await ask(entry).promise; } catch (e) { /* asked again below */ }
  return ask(entry).promise;
}

/** Where a report's ticket would go (see resolveTarget). Rejects when the tracker could not be asked. */
async function targetFor(id, reportId) {
  const entry = find(id, reportId);
  if (!entry) throw new Error(t('pilotReports.gone'));
  return settledTarget(entry);
}

/**
 * Whether a report's card offers a ticket. Answers at once, for drawing:
 * until the connections are known, a session the pilot started from a
 * ticket is taken to have its tracker still, and any other to have none,
 * so a button that could only fail is never drawn.
 */
function offersTicket(entry) {
  // Filed already: its session is still to open, whatever the trackers say now.
  if (entry?.filed) return true;
  const { connectionId } = ask(entry);
  return connectionId === undefined ? !!entry.from.connectionId : !!connectionId;
}

/** Why a report has no ticket to offer, as the user reads it. */
function noTicketReason(entry) {
  return t(_targets.get(entry.id)?.reason === 'several' ? 'pilotReports.severalTrackers' : 'pilotReports.noTracker');
}

// Reports being turned into a ticket and a session, and the step each is at:
// what the card shows meanwhile, since the whole run takes seconds (the
// tracker twice, then `git worktree add`, which checks out every file).
const _busy = new Map(); // report id -> 'ticket' | 'worktree' | 'session'
const _listeners = new Set();

function notify() {
  for (const fn of _listeners) {
    try { fn(); } catch (e) { console.error('[PilotReports] listener failed:', e); }
  }
}

function setStep(reportId, step) {
  if (step) _busy.set(reportId, step);
  else _busy.delete(reportId);
  notify();
}

/** The step a report's ticket and session are at, or null when nothing runs for it. */
function stepOf(reportId) {
  return _busy.get(reportId) || null;
}

/**
 * Called whenever a report starts, moves on or stops being worked on, and
 * when what its card can offer becomes known. Returns the unsubscribe.
 */
function onChange(fn) {
  _listeners.add(fn);
  return () => _listeners.delete(fn);
}

/**
 * A ticket for the report and a session on it in the topic, sent its brief
 * at once. The ticket goes in the reporting session's tracker and its
 * ticket's team, or wherever resolveTarget says; `containerId` is the team
 * the user picked on the card when the tracker has several and nothing says
 * which. Null when one is already being made for it: a second click, from
 * the card or the Navigator's Confirm, would make a second ticket. Once the
 * ticket is created it is kept on the card (`filed`), so a session that
 * fails to open is retried on that ticket, and the error says which
 * (`err.filed`).
 * @param {{ containerId?: string }} [opts]
 */
async function openSession(id, reportId, { containerId: picked = null } = {}) {
  if (_busy.has(reportId)) return null;
  const entry = find(id, reportId);
  const td = terminals().getTerminal(id);
  if (!entry || !td) throw new Error(t('pilotReports.gone'));
  // The ticket an earlier run filed before its session failed to open: what
  // is left to do is that session, never a second ticket.
  let filed = entry.filed || null;
  setStep(reportId, filed ? 'worktree' : 'ticket');
  try {
    let issue = null;
    if (!filed) {
      const target = await settledTarget(entry);
      if (!target) throw new Error(noTicketReason(entry));
      let containerId = target.containerId ?? null;
      if (target.containers) {
        // Never the first of several: the user said which, or nothing is made.
        if (!target.containers.some((c) => c.id === picked)) throw new Error(t('pilotReports.containerNeeded'));
        containerId = picked;
      }
      const title = entry.title || entry.details.split('\n')[0].slice(0, 120) || `Follow-up of ${entry.from.ticket || entry.from.name}`;
      const description = [
        entry.details,
        entry.head ? `Changes may already be on the branch \`${entry.head}\`.` : '',
        entry.from.ticket ? `Found by the session working on ${entry.from.ticket}.`
          : entry.from.name ? `Found by the session "${entry.from.name}".` : '',
      ].filter(Boolean).join('\n\n');
      const created = await api().issueTrackers.createIssue(target.connectionId, { title, description, containerId });
      if (!created?.ok) throw new Error(created?.error || t('pilotReports.createFailed'));
      issue = created.issue;
      filed = { connectionId: target.connectionId, ref: issue.ref, key: issue.key || keyOf(issue.ref), title: issue.title || title };
      // On the card, and saved, before anything else can fail: the worktree
      // or the session failing used to leave the ticket in the tracker with
      // nothing here knowing it, and each retry filed one more.
      terminals().updateTerminal(id, { pilotReports: reportsOf(id).map((r) => (r.id === reportId ? { ...r, filed } : r)) });
      save();
    }
    const projects = require('../state/projects.state');
    const project = projects.getProject(entry.from.projectId) || projects.getProject(td.parentProjectId || td.project?.id) || td.project;
    let launched;
    try {
      launched = await require('./TicketSessions').launch({
        project,
        topic: td.topic || null,
        connectionId: filed.connectionId,
        ref: filed.ref,
        // Read again by its ref on a retry: the card keeps only what names it.
        ...(issue ? { issue } : {}),
        onStep: (step) => setStep(reportId, step),
      });
    } catch (e) {
      // Said with the ticket it is about, which exists from now on.
      e.filed = filed;
      throw e;
    }
    // What the journal keeps of it: the ticket filed, the session and the worktree it opened.
    const opened = launched?.id != null ? terminals().getTerminal(launched.id) : null;
    remove(id, reportId, 'ticket', {
      tickets: [{ key: filed.key, connectionId: filed.connectionId, ref: filed.ref, title: filed.title, created: true }],
      tabs: opened?.tabId ? [{ tabId: String(opened.tabId), name: opened.name || null, cwd: launched.dir || null, topicId: td.topic?.id || null, topicName: td.topic?.name || null, opened: true }] : [],
      worktrees: launched?.dir ? [{ dir: launched.dir, branch: launched.branch || null, projectPath: project?.path || null, created: true }] : [],
    });
    return { issue: issue || { key: filed.key, ref: filed.ref, title: filed.title }, ...launched };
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
  chat.onPilotChildQuery(({ requestId, tabId, topic, kind } = {}) => {
    let child = null;
    try { child = answerFor(tabId, { topic, kind }); } catch (e) { console.error('[PilotReports] child query failed:', e); }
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
  _targets.clear();
  _busy.clear();
  _unsubscribe?.();
  _unsubscribe = null;
}

module.exports = {
  init, childOf, answerFor, deliver, show, reportsOf, remove, raise, applyDecision, messageFor, sendToPilot, releaseHeld, openSession,
  targetFor, offersTicket, stepOf, onChange,
  _reset,
};
