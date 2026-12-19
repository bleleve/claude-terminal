'use strict';

const { isUserActionTool } = require('../../shared/user-action');

/**
 * What a topic's sessions send up to its pilot (renderer/services/PilotReports.js).
 *
 * A session reports to its topic's pilot with the Claude Terminal MCP
 * server's `pilot_report` tool: that its own work landed (`done`, the
 * handoff), that its part is ready and waits on the pilot without having
 * landed (`ready`), a decision for the user it waits on that changes the topic's plan
 * or another session's work (`question`; one about its own ticket is asked in
 * the session), or work it found outside its own (a bug, a follow-up). The MCP
 * server cannot tell which session called it; an SDK hook on every chat
 * session can. On `pilot_report` the hook asks the renderer, which knows the
 * topics, whether the tab has a pilot to report to, and which one hears a
 * report of that kind (a done or ready one goes to the session of its topic
 * that opened it and leads it, a sub-pilot, anything else to its topic's
 * pilot; for a session outside any topic, the pilot of the topic it names); if so the
 * report is handed to the renderer and the call goes through marked
 * delivered, so the tool can say where it went.
 *
 * A session may open as many pull requests as its work needs: a migration
 * shipped ahead of the change that uses it, a fix split in two. This hook
 * used to refuse a ticket session's second one; the user lifted that rule
 * (2026-12-08). What tells the Ground crew a session's work is over is its
 * tickets, not a count of pull requests (renderer/services/AutopilotCrew.js).
 *
 * The same hook stamps the calling tab on `terminal_create`, so a session
 * another one opens joins its caller's topic (renderer/features/mcpTabCreate.js),
 * and on `tab_send`, so the session receiving a message is told who sent it and
 * the chat draws it apart from the user's prompts (renderer/features/mcpTabSend.js):
 * the server cannot tell that either. The stamp changes the input only; the
 * call still goes through the session's permissions. The same stamp lets a
 * session put on hold (`tab_send` with `hold`) say who it waits on
 * (renderer/ui/components/terminal/sessionHold.js).
 *
 * A topic's session does not create tickets either: whether found work
 * becomes a ticket, and a session on it, is the pilot's call. A tracker's
 * "create an issue" tool called by a session with a pilot (the pilot aside)
 * is refused, and what it would have filed goes to the pilot as a report,
 * where the user (or the Navigator) decides.
 *
 * Unless the user already decided, in the session: once the user has answered
 * one of its questions (userAnswered), a ticket it files before another
 * message reaches it goes through. A pilot may well brief a session to put
 * the ticket to the user itself, and the user said yes there; refusing it
 * then sent the same ticket to the pilot as found work, so the user decided
 * it twice, and the card's "new ticket and session" offered a second session
 * for a fix the first was already making. The Navigator answering in AUTO
 * does not count: a ticket is only ever the user's (AutopilotService).
 *
 * A question sent through the pilot is answered once, there. Until a message
 * reaches the session again (the pilot relaying the answer, or the user
 * typing in the tab: messageReached), its own AskUserQuestion is refused and
 * the session told to wait for the pilot. A session used to send the
 * question up and then ask it in its own tab as well: the user answered it
 * in the pilot, and then again in the session, whose prompt the pilot's
 * relayed answer sat queued behind.
 *
 * A part reported `ready` waits on the pilot the same way: the review, the
 * approval or the merge it needs is the pilot's next step, and the pilot asks
 * the user for it. Until a message reaches the session, its AskUserQuestion
 * and its `request_user_action` are refused, and the session is not sent back
 * by the Stop hook for ending on what the user still has to do
 * (UserWaitGuard's `waitsElsewhere`). A session used to report a pull request
 * ready, get sent back by that hook for its last words ("approve this
 * head"), and ask the user to approve it in its own tab while the pilot
 * asked the same thing in its tab: the user marked both done.
 *
 * The hold is on the tab the report went to (`to`): a ready one may have gone
 * to the session that leads it (renderer terminal/topics.js leadOf), and once
 * that one closes, the same question resolves to the topic's pilot, which
 * never got the report and will send nothing. The hold is lifted then, as for
 * a pilot that left: the session was otherwise refused every question until
 * the user typed into it.
 *
 * A session its pilot gave work to owes the pilot a word until it reports
 * (renderer/services/PilotStalls.js), and a pilot is not told when a session
 * rests. A turn that ends owing it, with nothing to wake the session, is sent
 * back once by UserWaitGuard's Stop hook to report (`owesReport`). A review
 * that wrote its findings to a file and stopped used to leave its pilot
 * waiting, and the Ground crew with nothing to close it on: without a ticket
 * or a pull request, a `done` report is what says its work is over.
 *
 * What it owes is kept here too (`owing`), and marked when the session reads
 * the pilot's message, not when the message is queued (turnsFor): a brief
 * queued behind a turn that had just reported `done` made that turn owe a
 * word on a message it had not read, and sent it back to report `done` a
 * second time, so the pilot started its next step twice. The renderer still
 * has the last word on what it owes (the user typing into the session, the
 * topic's pilot gone), and is only asked about a tab marked here: most tabs
 * never had a pilot, and their turns end without a round trip. Nor is a turn
 * the app runs on its own sent back (a context handoff's summary, an idle
 * compaction): it was told to write a summary and nothing else, and a turn
 * sent back to report there left the handoff with no summary at all.
 *
 * Whether a tab has a pilot is asked of the renderer when it matters, not
 * fixed at start: a topic can get its pilot after its sessions started. A
 * failure here never blocks a session: the hook then lets the call through,
 * and the tool says nothing was delivered.
 */

/** Only these reach the hook; the CLI matches the pattern against the tool name. */
const MATCHER = 'mcp__.*';
const ASK_MATCHER = 'AskUserQuestion';
const REPORT_TOOL = /^mcp__.+__pilot_report$/;
const CREATE_TOOL = /^mcp__.+__terminal_create$/;
const SEND_TOOL = /^mcp__.+__tab_send$/;
/**
 * A tracker's tool that files a new ticket: `create_issue` and its kin
 * (GitHub, Jira, …), and Linear's `save_issue` without an `id` (with one, it
 * updates).
 */
const NEW_TICKET_TOOL = /^mcp__.+__(?:(?:jira_)?create[_-]?(?:issue|ticket)|new[_-]?(?:issue|ticket))$/i;
const SAVE_ISSUE_TOOL = /^mcp__.+__save[_-]?issue$/i;
function filesTicket(toolName, toolInput) {
  if (typeof toolName !== 'string') return false;
  if (NEW_TICKET_TOOL.test(toolName)) return true;
  return SAVE_ISSUE_TOOL.test(toolName) && !toolInput?.id;
}
const MAX_TEXT = 4000;

const clip = (s, n = MAX_TEXT) => {
  const text = typeof s === 'string' ? s.trim() : '';
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

const isReportTool = (toolName) => typeof toolName === 'string' && REPORT_TOOL.test(toolName);

/**
 * A message framed as the topic's pilot's (renderer chat/relayedReports.js
 * formatMessage writes `sender="pilot"` first). Anywhere in the text: past a
 * context handoff, the message a new session opens on follows the summary. A
 * body cannot forge it: the frame's own tag is escaped inside it.
 */
const PILOT_FRAME = /(?:^|\n)<session-message sender="pilot"[\s>]/;
/**
 * A turn the app runs on its own, whose prompt says what to write: a context
 * handoff's summary (chat/contextHandoff.js REQUEST_TAG, for the context, an
 * idle conversation or an account switch) or a compaction
 * (chat/idleCompact.js IDLE_COMPACT_COMMAND, or the user's own /compact).
 */
const INTERNAL_PROMPT = /^\s*(?:<context-handoff-request[\s/>]|\/compact(?:\s|$))/;

/** What a message pushed to a session is, for the turn that reads it. */
const classify = (text) => {
  const s = typeof text === 'string' ? text : '';
  return { work: PILOT_FRAME.test(s), internal: INTERNAL_PROMPT.test(s) };
};

const allow = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput } });
const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
// The input changed and nothing decided: the call goes through the session's
// permissions as it would have (the CLI applies an `updatedInput` that comes
// without a `permissionDecision` and runs its usual checks).
const stamp = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } });

/**
 * @param {object} deps
 * @param {(tabId: string, opts?: { topic?: string, kind?: string }) => Promise<{ ticket: string, pilot: string, pilotTab?: string, ticketSession?: boolean }|null>} deps.askChild
 *   the renderer's answer: is this tab in a topic with a pilot (or, for a
 *   report naming one, is there an open topic of that name), and which pilot
 *   (its name, and its tab id)
 * @param {(report: { tabId: string, report: object }) => void} deps.emit hands a report to the renderer
 * @param {(...args: any[]) => void} [deps.log]
 */
function createPilotGuard({ askChild, emit, log = (...a) => console.warn(...a) }) {
  /**
   * Tabs whose session put a question to the user through its pilot, or
   * reported its part ready, and has not heard back since:
   * tab id -> { kind, title, at, topic, to }, `to` the tab id the report went
   * to, when the renderer named it.
   * @type {Map<string, { kind: 'question'|'ready', title: string, at: number, topic: string, to: string|null }>}
   */
  const waiting = new Map();
  /**
   * Tabs whose user answered one of the session's questions since the last
   * message reached it: tab id -> when.
   * @type {Map<string, number>}
   */
  const answered = new Map();
  /**
   * Tabs whose session read work from its pilot and has not reported on it
   * since (done, ready or a question): the only tabs asked about, as their
   * turn ends, whether they owe their pilot a word. Found work does not
   * settle it, as for the Navigator (renderer/services/PilotStalls.js): it is
   * someone else's, and the session still owes a word on its own. Kept by
   * tab, not by session: a tab carries on in a new session past a context
   * handoff or an account switch, and still owes the same word.
   * @type {Set<string>}
   */
  const owing = new Set();

  /**
   * The hooks for one session.
   * @param {() => { tabId: string|null, cwd: string|null }} getContext read when a hook runs
   */
  function hooksFor(getContext) {
    async function pre(input) {
      try {
        const ctx = getContext() || {};
        if (!ctx.tabId) return {};
        const toolName = input?.tool_name;
        const toolInput = input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};

        // A session opening another, or writing to one: say which tab asks,
        // so the new one can join its topic, a message can say who it is
        // from, and a session put on hold names who it waits on. Stamped,
        // never allowed: either stays subject to this session's permissions.
        if (typeof toolName === 'string' && (CREATE_TOOL.test(toolName) || SEND_TOOL.test(toolName))) {
          return stamp({ ...toolInput, callerTabId: ctx.tabId });
        }

        // A ticket filed by a topic's session: the pilot's call, sent to it,
        // unless the user just decided it in this session.
        if (filesTicket(toolName, toolInput)) {
          if (answered.has(ctx.tabId)) return {};
          // Found work, which the topic's pilot decides: named after that one.
          const child = await askChild(ctx.tabId, { kind: 'report' });
          if (!child) return {};
          const title = clip(String(toolInput.title || toolInput.summary || ''), 200);
          const details = clip(String(toolInput.description || toolInput.body || ''));
          emit({ tabId: ctx.tabId, report: { kind: 'report', title, details } });
          return deny(`Not created: in this topic, whether work becomes a ticket, and a session on it, is the pilot's decision${child.pilot ? ` (${child.pilot})` : ''}. What you were filing${title ? ` ("${title}")` : ''} was sent to the pilot as a report, so do not file it again: carry on with your own work.`);
        }

        // The session asks the user to do something while it waits on its pilot.
        if (isUserActionTool(toolName)) return await refuseWhileWaiting(ctx.tabId);

        if (!isReportTool(toolName)) return {};

        // A session outside any topic may name the one it works for.
        const topic = typeof toolInput.topic === 'string' ? clip(toolInput.topic, 80) : '';
        const kind = toolInput.done === true ? 'done' : toolInput.ready === true ? 'ready' : toolInput.question === true ? 'question' : 'report';
        // Which pilot hears it depends on its kind (a sub-pilot hears only a
        // done or a ready one): the tool names that one.
        const child = await askChild(ctx.tabId, { ...(topic ? { topic } : {}), kind });
        // No pilot to report to: the tool itself says so.
        if (!child) return {};
        const title = clip(String(toolInput.title || ''), 200);
        // A done or ready report's links and proof line come apart from its
        // details, so the pilot gets them even when the details are cut short.
        const prs = Array.isArray(toolInput.prs) ? toolInput.prs.filter((p) => typeof p === 'string' && p.trim()).slice(0, 5).map((p) => clip(p, 300)) : [];
        const proof = clip(String(toolInput.proof || ''), 200);
        emit({ tabId: ctx.tabId, report: { kind, title, details: clip(String(toolInput.details || '')), ...(prs.length ? { prs } : {}), ...(proof ? { proof } : {}), ...(topic ? { topic } : {}) } });
        // Found work is someone else's: the session still owes a word on its own.
        if (kind !== 'report') owing.delete(ctx.tabId);
        if (kind === 'question' || kind === 'ready') waiting.set(ctx.tabId, { kind, title, at: Date.now(), topic, to: child.pilotTab || null });
        return allow({ ...toolInput, delivered: true, pilot: child.pilot || '' });
      } catch (e) {
        log('[PilotGuard] PreToolUse failed, letting the call through:', e?.message || e);
        return {};
      }
    }

    /**
     * Refused while the session waits on its pilot: a question it sent up
     * (most often the same one, asked twice), or a part it reported ready
     * (whose next step the pilot asks the user for).
     * @param {string|null} tabId
     */
    async function refuseWhileWaiting(tabId) {
      const open = tabId ? waiting.get(tabId) : null;
      if (!open) return {};
      // A pilot that left will relay nothing: the session asks for itself.
      // So does one that now resolves to another tab than the report went
      // to: its lead closed, and the topic's pilot never got that report.
      const child = await askChild(tabId, { ...(open.topic ? { topic: open.topic } : {}), kind: open.kind });
      if (!child || (open.to && child.pilotTab && child.pilotTab !== open.to)) {
        waiting.delete(tabId);
        return {};
      }
      const minutes = Math.max(0, Math.round((Date.now() - open.at) / 60000));
      const when = minutes < 1 ? 'just now' : `${minutes} min ago`;
      const pilot = child.pilot ? ` (${child.pilot})` : '';
      const title = open.title ? `: "${open.title}"` : '';
      if (open.kind === 'ready') {
        return deny(`Not asked: you told your pilot${pilot} ${when} that your part is ready${title}. What it needs next (a review, an approval, the merge) is the pilot's step: the pilot asks the user for it and sends you a message. Do not ask the user here as well, or they answer twice: end your turn and wait for the pilot's message.`);
      }
      return deny(`Not asked: you sent the user a question through your pilot${pilot} ${when}${title}. The pilot puts it to the user, who answers it once, there, and the pilot sends you the answer as a message. Do not ask it here as well: carry on with what does not depend on the answer, or end your turn. Ask any other question once the pilot's message has reached you: here if it is about your own ticket, with pilot_report and question: true if it changes the topic's plan.`);
    }

    // The session asks the user while it waits on its pilot.
    async function ask() {
      try {
        const ctx = getContext() || {};
        return await refuseWhileWaiting(ctx.tabId);
      } catch (e) {
        log('[PilotGuard] PreToolUse on AskUserQuestion failed, letting the call through:', e?.message || e);
        return {};
      }
    }

    return {
      PreToolUse: [{ matcher: MATCHER, hooks: [pre] }, { matcher: ASK_MATCHER, hooks: [ask] }],
    };
  }

  /**
   * A message reached the tab's session: the pilot relaying the answer, or
   * the user writing in the tab. Either way it no longer waits on the pilot.
   * @param {string|null} tabId
   */
  function messageReached(tabId) {
    if (!tabId) return;
    waiting.delete(tabId);
    answered.delete(tabId);
  }

  /**
   * The user (not the Navigator in AUTO) answered one of the tab's questions:
   * until the next message, the session acts on what the user decided.
   * @param {string|null} tabId
   */
  function userAnswered(tabId) {
    if (tabId) answered.set(tabId, Date.now());
  }

  /**
   * Whether the tab's session waits on its pilot: for the user's answer to a
   * question it sent up, or for the next step of a part it reported ready.
   * @param {string|null} tabId
   */
  function waitsOnPilot(tabId) {
    return !!tabId && waiting.has(tabId);
  }

  /**
   * The turns of one session, as far as its pilot is concerned: which turn
   * reads a message, so that the work a pilot's message brings is owed from
   * the turn that reads it, and a turn the app runs on its own is known as
   * such when it ends.
   *
   * A message pushed while no turn runs opens one and is read by it. One
   * pushed while a turn runs waits behind it: what it brings counts from that
   * turn's `result`, which comes after its Stop hook, so the turn that ends
   * is judged on what it read. The CLI may also hand it to the running turn
   * between two tool calls; that turn then rests without being sent back for
   * it, the safe side. A turn the CLI starts on its own (a background task's
   * notification) is seen by its first streamed message.
   *
   * @param {() => string|null} getTabId read when a message is read
   */
  function turnsFor(getTabId) {
    let open = false;
    let internal = false;
    /** Pushed while a turn ran: read by the next one. */
    let queued = [];
    /** Read at the last turn's end: what the turn the CLI starts next reads. */
    let next = [];

    function read(messages) {
      const tabId = getTabId();
      if (tabId && messages.some((m) => m.work)) owing.add(tabId);
    }
    function start(messages) {
      open = true;
      internal = messages.length > 0 && messages.every((m) => m.internal);
      next = [];
    }

    return {
      /** A message went into the session's queue. */
      pushed(text) {
        const m = classify(text);
        if (open) { queued.push(m); return; }
        read([m]);
        start([...next, m]);
      },
      /** The stream shows a turn at work (an assistant message, a delta). */
      active() {
        if (!open) start(next);
      },
      /** The turn's `result`: it is over, and its Stop hook has run. */
      ended() {
        read(queued);
        next = queued;
        queued = [];
        open = false;
        internal = false;
      },
      /** Whether the turn running is one the app runs on its own. */
      internal: () => open && internal,
    };
  }

  /**
   * Whether the tab's session ends its turn owing its pilot a word: it read
   * work from its pilot it has not reported on since, and nothing will wake
   * it (a prompt open, a background task, a dated wait, a scheduled job, a
   * hold, a session it handed work to still at work). Its pilot is not told
   * when it rests, so the turn is sent back once to report (UserWaitGuard).
   * Not once it reported, nor while it waits on its pilot, nor at the end of
   * a turn the app runs on its own (`internal`). A tab never marked here is
   * not asked about: the turn of a session no pilot gave work to ends at
   * once. Otherwise the renderer decides, which keeps its own marks
   * (PilotStalls): not the pilot, nor a session the user typed into (it is
   * theirs then), nor one whose topic has no pilot (any more); no answer is
   * a no.
   * @param {string|null} tabId
   * @param {{ internal?: boolean }} [turn] the turn that ends
   */
  async function owesReport(tabId, { internal = false } = {}) {
    if (!tabId || internal || !owing.has(tabId) || waiting.has(tabId)) return false;
    const child = await askChild(tabId);
    return !!child && child.owes === true && child.woken !== true;
  }

  /**
   * The renderer's word on what a tab owes, for what main cannot see: a
   * ticket handed out in the pilot's topic with its brief sent, a restored
   * tab that still owed its pilot a word (owes), or the user typing into the
   * session, its pilot stopping, the tab moving to another topic (owes
   * nothing any more).
   * @param {string|null} tabId
   * @param {boolean} owes
   */
  function setOwes(tabId, owes) {
    if (!tabId || typeof tabId !== 'string') return;
    if (owes) owing.add(tabId);
    else owing.delete(tabId);
  }

  return { hooksFor, messageReached, userAnswered, waitsOnPilot, owesReport, setOwes, turnsFor };
}

module.exports = { createPilotGuard, isReportTool, filesTicket, classify, MATCHER, ASK_MATCHER };
