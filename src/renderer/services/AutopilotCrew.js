/**
 * The Autopilot's crew (design/autopilot.md): the agents that watch topics
 * and pull requests rather than a prompt a session waits on. The Mechanic
 * keeps a session's pull requests flying; the Ground crew clears the runway
 * after landing.
 *
 * The Mechanic looks at each resting chat session's pull requests. One that
 * needs the session (a red check, conflicts, its base to bring in, changes
 * requested) gets the prompt the session's Git tab drafts for it, sent to the
 * session: on Confirm in ASK, by itself in AUTO, one at a time per session.
 * A red check main fails too is not the branch's to fix: it says so and
 * sends nothing. Each state is asked once: a red check, conflicts or a base
 * per head commit, changes requested per review.
 *
 * The Ground crew clears the runway after each landing, session by session:
 *
 *   - a session of a topic that rests is finished when its work is over
 *     (finishedBy): its linked tickets all done or canceled in the tracker,
 *     with none of its pull requests still open; or, for a session with no
 *     ticket, its pull requests all done, one merged at least. A session may
 *     open several pull requests, the next one after the last merged, so in
 *     AUTO a session without a ticket closes by itself only once it has
 *     rested NO_TICKET_QUIET_MS since its last merge and its last turn, with
 *     no scheduled job to wake it (quietSinceLanding); until then it is only
 *     proposed. One that opens its pull requests one after another is at
 *     work on the next, or told to start it, well within that. A merged pull
 *     request is not enough while a ticket stays open: a ticket can wait on
 *     purpose (checks due on a date, a rollout to watch), and that work needs
 *     the session. The crew does not move a ticket on its own. A finished session's
 *     tab closes, and its worktree is cleaned and removed: the processes
 *     still running in it stopped, the Docker Compose stacks started from it
 *     taken down (never their volumes), the worktree removed (never forced:
 *     one with changes or commits not pushed, or that a tab outside the topic
 *     uses, is kept and said), its branch deleted with `git branch -d`, which
 *     git refuses when it is not merged here;
 *   - a session that reported its own work done to its pilot (`pilot_report`,
 *     services/PilotReports.js) and took no turn since is finished as well,
 *     with none of its pull requests open. Its ticket may still be open: one
 *     ticket shared by several sessions, each landing a part of it, stays open
 *     long after this one's part landed. Then its word stands against the
 *     ticket's and the user settles it, in AUTO too: Confirm moves the ticket
 *     to Done and closes the session, Dismiss keeps the session open. The
 *     crew never moves a ticket otherwise;
 *   - a session without a ticket that reported to its pilot the pull
 *     requests it waits on (`pilot_report`, kind `ready`), and took no turn
 *     since, is finished once they have all landed, one merged at least, with
 *     none of its own still open, and closes in AUTO as one whose own pull
 *     requests landed. A review reports the pull request it read as ready and
 *     its pilot merges it: nobody tells the review, which waited for good
 *     before this (2026-12-18: six reviews in one topic, their pull requests
 *     merged the day before);
 *   - never the topic's pilot (the session that planned it): once it is the
 *     only session left and its work is over by the same rule, closing it is
 *     proposed, and only ever proposed, in AUTO too;
 *   - never a sub-pilot (a session of the topic that opened and briefed
 *     sessions of its own, terminal/topics.js leadOf) while one of those is
 *     open: it is their pilot until they are done.
 *
 * In ASK each is a proposal on the topic's card on the board, Confirm or
 * Dismiss. With several sessions, each is a box ticked by default: one the
 * user unticks stays open on Confirm, and is not proposed again until its
 * state changes (a new pull request, another report of its work done). In
 * AUTO the finished sessions close by themselves within the
 * hourly cap, and it says what it did. Not over a result the user has not
 * read yet, nor the tab on screen: then it proposes, and says why it waits.
 * A session's unread result is its pilot's first, when it has one: what it
 * reported, or what the Navigator found worth passing on (unreadHolds).
 * It is a rule of the app's, not a model: nothing to instruct, nothing to
 * teach.
 *
 * While its closing waits, a finished session is not woken by an agent: a
 * message an agent sends it (tab_send, terminal_send_command) is refused
 * with the reason and what to do instead, a new session with a brief, and
 * the proposal is raised to the user (refuseSend). That holds whatever the
 * agent's own instructions say, which is the point: a pilot told to "resume
 * the sessions after the restart" follows its project's memory, not ours.
 * What a session reports to its pilot is never refused: it is the pilot's to
 * weigh, even when the pilot's own closing is proposed.
 *
 * Why here and not in main, like the Navigator: topics and tabs live in the
 * renderer, and so do the pull requests the board reads. What main keeps is
 * what every agent shares: its stats and trust ladder, the day's log, the cap
 * and the states already settled (`autopilot:crew-record`, `crew-handled`).
 * Its proposals live in the renderer's autopilot state beside main's, keyed
 * by the state they settle, and are made again from the tabs after a restart.
 *
 * Pull requests are read the board's way (MoveBoard.refreshOverviews, one
 * shared cache), only for the sessions of a topic whose project has a crew
 * agent on, at most once a minute each.
 *
 * The Navigator watches topics here too, by a rule: a topic where nothing
 * moves because a session its pilot gave work to stopped without reporting
 * (services/PilotStalls.js). It tells the pilot, with that session's last
 * words: on Confirm in ASK, by itself in AUTO within the hourly cap. A
 * session a sub-pilot opened is the sub-pilot's to hear about: each lead of
 * a topic is watched for the sessions it leads (leadGroups).
 */

'use strict';

const A = require('../../shared/autopilot');
const { t } = require('../i18n');
const { autopilotState, proposalFor } = require('../state/autopilot.state');
const { sessionPrRows } = require('./dashboard/moves');
const Stalls = require('./PilotStalls');

const TICK_MS = 60 * 1000;
const SETTLE_MS = 3000;
const HOUR_MS = 60 * 60 * 1000;
const FINISHED = ['done', 'canceled'];
/** What the Mechanic answers, in the order the Git tab ranks them. */
const MECHANIC_CODES = ['conflicts', 'ciFailed', 'changesRequested', 'behind'];
/** How long a base's checks are trusted before they are read again. */
const BASE_TTL_MS = 5 * 60 * 1000;
/**
 * How long a ticket's state is trusted before it is read again. Every pass
 * reads the tickets of each resting session, and the tracker is behind each
 * read: a pilot holding 27 tickets was 27 calls a minute.
 */
const TICKET_TTL_MS = 5 * 60 * 1000;

const api = () => window.electron_api;
const terminalsState = () => require('../state/terminals.state').terminalsState;
const board = () => require('../ui/components/MoveBoard');

let _timer = null;
let _settle = null;
let _running = false;
let _again = false;
let _unsubscribe = [];
let _lastStore = null;
/** Keys whose proposal was counted this session: "proposed" once per state. */
const _counted = new Set();
/**
 * Keys settled here this session (done, or turned down). Main remembers them
 * too (`seen`), but its answer can land after the next pass: without this a
 * prompt could be sent twice.
 */
const _settled = new Set();
const settled = (store, key) => _settled.has(key) || !!store.seen?.[key];
function settle(key) { _settled.add(key); }
/** Pull request URL -> what the Mechanic would do once its session rests (it is at work). */
const _mechanicWaiting = new Map();
/** Keys the journal was told the Mechanic waits on, once per state. */
const _waitNoted = new Set();
/** Keys the user is being told about, the base still being read. */
const _notifying = new Set();
/** renderer.js's showNotification; quiet when the tab is on screen or notifications are off. */
let _notify = () => false;
/** `${repo}@${base}` -> { at, failing: Set<string>|null }: the base's red checks. */
const _baseChecks = new Map();
/** `${connectionId}:${key}` -> { at, category }: a ticket's state, as last read. */
const _ticketStates = new Map();
/** `owner/repo#number` -> { at, pr }: a pull request a session reported ready, as last read. */
const _readyPrStates = new Map();

// ── Reading the tabs ─────────────────────────────────────────────────────────

/** The project a tab belongs to: a worktree tab belongs to its parent project. */
function projectIdOf(td) {
  return td?.parentProjectId || td?.project?.id || null;
}

function projectPathOf(td) {
  if (td?.parentProjectId) {
    try {
      const parent = require('../state/projects.state').getProject(td.parentProjectId);
      if (parent?.path) return parent.path;
    } catch (e) { /* fall back on the tab's own */ }
  }
  return td?.project?.path || null;
}

// Background work still running counts: the session wakes when it ends, so
// it is neither to be nudged nor to be closed.
const isBusy = (td) => td.status === 'working' || td.status === 'loading' || !!td.pendingPermission || td.backgroundTasks > 0;

/** Whether `p` is `dir` or inside it, whatever the separator. */
function inside(p, dir) {
  if (!p || !dir) return false;
  const norm = (x) => String(x).replace(/\\/g, '/').replace(/\/+$/, '');
  const a = norm(p);
  const b = norm(dir);
  return a === b || a.startsWith(`${b}/`);
}

function hash(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

// ── The Ground crew ──────────────────────────────────────────────────────────

/** How long the closed sessions' own processes are given to exit before the cleanup looks. */
let closeSettleMs = 1500;

/** A session's own pull requests: what it opened, read from its overview. */
function prsOf(td, overviewOf) {
  return sessionPrRows(overviewOf(td)).filter((r) => r.kind === 'pr' && r.pr);
}

/** All done, one merged at least: a session whose work landed. */
function landedPrs(rows) {
  return rows.length > 0 && rows.every((r) => r.verdict.group === 'done') && rows.some((r) => r.pr.state === 'merged');
}

/**
 * How long a session without a ticket must rest after its last pull request
 * merged before AUTO closes it by itself. Without a ticket, only that says no
 * other pull request is coming (2026-12-13: in a project with no tracker,
 * every session the crew found finished waited for the user's Confirm, the
 * crew set to AUTO notwithstanding).
 */
const NO_TICKET_QUIET_MS = 10 * 60 * 1000;

/** When the last of these pull requests merged, or null when none says. */
function lastMergedAt(rows) {
  let last = null;
  for (const r of rows) {
    if (r.pr?.state !== 'merged') continue;
    const at = Date.parse(r.pr.mergedAt || r.pr.updatedAt || '');
    if (Number.isFinite(at) && (last === null || at > last)) last = at;
  }
  return last;
}

/**
 * Whether a session without a ticket, its pull requests landed, has stayed
 * quiet long enough to be closed without the user: NO_TICKET_QUIET_MS since
 * its last merge and since its last turn ended, with no scheduled job of its
 * own (being at work, a dated wait and a hold already keep it out of the
 * finished ones). A merge time nobody gives keeps it proposed only, as
 * before.
 */
function quietSinceLanding(td, rows, now) {
  if (Array.isArray(td.crons) && td.crons.length) return false;
  const merged = lastMergedAt(rows);
  if (merged === null) return false;
  const since = Math.max(merged, Number.isFinite(td.restedAt) ? td.restedAt : 0);
  return now - since >= NO_TICKET_QUIET_MS;
}

const sessionKeyOf = (tabId, td) => td.claudeSessionId || `tab:${tabId}`;
const urlsOf = (rows) => rows.map((r) => r.pr.url).filter(Boolean).sort();

/** The worktrees a session leaves: to remove (its branch merged, clean), or kept and why. */
function worktreesOf(td, overviewOf, elsewhere) {
  const worktrees = [];
  const kept = [];
  const ov = overviewOf(td);
  if (ov?.mode !== 'session') return { worktrees, kept };
  for (const ws of ov.workspaces || []) {
    if (ws.isRoot || ws.removed || !ws.dir) continue;
    // Only a worktree whose branch landed: anything else is still work.
    if (ws.pr?.pullRequest?.state !== 'merged') continue;
    const d = ws.dirty || {};
    const changes = (d.staged || 0) + (d.unstaged || 0) + (d.untracked || 0) + (d.conflicts || 0);
    if (changes || ws.ahead > 0) kept.push({ dir: ws.dir, reason: 'changes' });
    else if (elsewhere.some((o) => inside(o.cwd || o.project?.path, ws.dir))) kept.push({ dir: ws.dir, reason: 'inUse' });
    else worktrees.push({ dir: ws.dir, branch: ws.branch || null, projectPath: projectPathOf(td), remote: String(ws.dir).includes('://') });
  }
  return { worktrees, kept };
}

/**
 * A ticket's state category, read from its tracker at most every
 * TICKET_TTL_MS. An unreadable one is null and not kept, so the next pass
 * asks again.
 */
async function ticketCategory(connectionId, key, now = Date.now()) {
  const id = `${connectionId}:${key}`;
  const cached = _ticketStates.get(id);
  if (cached && now - cached.at < TICKET_TTL_MS) return cached.category;
  let category = null;
  try {
    const got = await api()?.issueTrackers?.getIssue?.(connectionId, key);
    category = got?.ok ? got.issue?.state?.category || null : null;
  } catch (e) { /* unknown */ }
  if (category) _ticketStates.set(id, { at: now, category });
  return category;
}

/** A session's linked tickets, each with its state category (null when unreadable). */
async function linkedTickets(td, now = Date.now()) {
  const links = api()?.issueLinks;
  if (!td.claudeSessionId || !links?.get) return [];
  let res = null;
  try { res = await links.get(td.claudeSessionId); } catch (e) { /* no tickets read */ }
  const out = [];
  for (const l of res?.ok ? res.links : []) {
    if (l.status !== 'linked' || out.some((x) => x.ref === l.ref)) continue;
    const key = l.ref.slice(l.ref.indexOf(':') + 1);
    out.push({ ref: l.ref, key, connectionId: l.connectionId, category: await ticketCategory(l.connectionId, key, now) });
  }
  return out;
}

/** A pull request still under way: anything not merged or closed. */
const openPrs = (rows) => rows.some((r) => r.verdict.group !== 'done');

const PR_URL = /^https:\/\/[^/\s]+\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)\/?$/;

/**
 * The pull requests a session reported ready to its pilot and still waits
 * on (`readyPrs`, set by services/PilotReports.js and dropped by its next
 * turn), as rows read from GitHub at most every TICKET_TTL_MS. One that
 * cannot be read is a row still under way, and is not kept, so the next pass
 * asks again: nothing is closed on a guess.
 */
async function readyPrRows(td, now = Date.now()) {
  const { prVerdict } = require('../ui/components/chat/sessionPrs');
  const rows = [];
  for (const url of Array.isArray(td.readyPrs) ? td.readyPrs : []) {
    const m = PR_URL.exec(String(url).trim());
    if (!m || rows.some((r) => r.key === url)) continue;
    const [, owner, repo, number] = m;
    const id = `${owner}/${repo}#${number}`.toLowerCase();
    let pr = null;
    const cached = _readyPrStates.get(id);
    if (cached && now - cached.at < TICKET_TTL_MS) pr = cached.pr;
    else {
      try {
        const res = await api()?.github?.pullRequest?.({ owner, repo, number: Number(number) });
        pr = res?.pullRequest || null;
      } catch (e) { /* unknown */ }
      if (pr) _readyPrStates.set(id, { at: now, pr });
    }
    rows.push({
      kind: 'pr',
      key: url,
      pr: pr ? { ...pr, url: pr.url || url, repo: `${owner}/${repo}` } : { url, number: Number(number), repo: `${owner}/${repo}`, state: null },
      verdict: pr ? prVerdict(pr) : { group: 'waiting', code: 'computing', params: {} },
    });
  }
  return rows;
}

const ticketDone = (tk) => FINISHED.includes(tk.category);

/**
 * Whether a resting session's work is over, and what says so. Its tickets
 * decide when it has any: all done or canceled, an unreadable one counting
 * as not done since nothing is closed on a guess, and none of its pull
 * requests still open. Without a ticket, its pull requests decide: all done,
 * one merged at least.
 *
 * A session that reported its own work done (`pilot_report`, kind `done`,
 * services/PilotReports.js) and has taken no turn since is finished too,
 * with none of its pull requests open: its word against a ticket still open
 * (`reportTicketOpen`: a ticket other sessions carry on, or one left for the
 * user to move), which only the user can settle; or, without a ticket, its
 * word that no other pull request is coming (`report`).
 *
 * Without a ticket either, a session that reported ready the pull requests
 * it waits on (`readyPrs`: a review's, or its own its pilot merges) and has
 * taken no turn since is finished once they have landed, read with its own
 * (`ready`): all done, one merged at least.
 * @returns {Promise<{ why: 'tickets'|'prs'|'ready'|'report'|'reportTicketOpen', rows: Array, tickets: Array }|null>}
 */
async function finishedBy(td, overviewOf, now = Date.now()) {
  const rows = prsOf(td, overviewOf);
  if (openPrs(rows)) return null;
  const tickets = await linkedTickets(td, now);
  const reported = !!td.doneReportAt;
  if (tickets.length) {
    if (tickets.every(ticketDone)) return { why: 'tickets', rows, tickets };
    return reported ? { why: 'reportTicketOpen', rows, tickets } : null;
  }
  if (reported) return { why: 'report', rows, tickets };
  if (landedPrs(rows)) return { why: 'prs', rows, tickets };
  const ready = (await readyPrRows(td, now)).filter((r) => !rows.some((o) => o.pr.url === r.pr.url));
  const all = [...rows, ...ready];
  return ready.length && landedPrs(all) ? { why: 'ready', rows: all, tickets } : null;
}

/**
 * What closing one session takes: its worktrees and, for a session that
 * reported its work done while a ticket stays open, that ticket, which the
 * user's Confirm moves to Done before the session closes.
 */
function sessionPlan(tabId, td, overviewOf, elsewhere, done = null) {
  const { worktrees, kept } = worktreesOf(td, overviewOf, elsewhere);
  const ticketsOpen = done?.why === 'reportTicketOpen'
    ? done.tickets.filter((tk) => !ticketDone(tk)).map(({ ref, key, connectionId }) => ({ ref, key, connectionId }))
    : [];
  // Why it is finished, kept for what an agent that sends it work is told (refusal).
  const why = done ? { why: done.why, tickets: done.tickets.map((tk) => tk.key) } : {};
  return { tabId, name: td.name || '', worktrees, kept, ...why, ...(ticketsOpen.length ? { ticketsOpen } : {}) };
}

/** The proposal's own words: what the suggestion line and the day's log show. */
function proposalOf(plan) {
  const all = (field) => plan.sessions.flatMap((s) => s[field] || []);
  const ticketsOpen = [...new Set(all('ticketsOpen').map((tk) => tk.key))];
  return {
    decision: plan.pilot ? 'close-pilot' : 'finish',
    topic: plan.topic,
    topicId: plan.topicId,
    sessions: plan.sessions.map((s) => s.name),
    worktrees: all('worktrees').length,
    kept: all('kept').length,
    ...(plan.pilot ? { why: plan.why } : {}),
    ...(ticketsOpen.length ? { ticketsOpen } : {}),
  };
}

/**
 * The key that keeps one session open once the user unticked it: its own
 * state, read as the set's key reads it, so it comes back when that changes.
 */
const keepKeyOf = (topicId, state) => `keep:${topicId}:${hash(state)}`;

/**
 * A plan cut to the sessions the user left ticked (`plan`), and those they
 * unticked to keep open (`keep`).
 */
function pickPlan(plan, excluded = []) {
  const out = new Set((excluded || []).map(String));
  const isOut = (s) => out.has(String(s.tabId));
  return { plan: { ...plan, sessions: plan.sessions.filter((s) => !isOut(s)) }, keep: plan.sessions.filter(isOut) };
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Move a ticket to the first Done state its tracker offers it. Only ever on
 * the user's Confirm of a session that reported its work done while the
 * ticket stayed open: the crew never moves a ticket on its own.
 * @returns {Promise<false|{ from: Object, to: Object }>} false when it did not
 *   move (already done or canceled); else the state it left and the one it took,
 *   which the journal keeps so the move can be undone
 */
async function moveToDone({ connectionId, key }) {
  const trackers = api()?.issueTrackers;
  if (!trackers?.getIssue || !trackers.updateIssue) throw new Error('no tracker');
  const got = await trackers.getIssue(connectionId, key);
  if (!got?.ok) throw new Error(got?.error || 'unreadable');
  if (FINISHED.includes(got.issue?.state?.category)) return false;
  const meta = await trackers.metadata(connectionId);
  if (!meta?.ok) throw new Error(meta?.error || 'no states');
  const { statesForIssue } = require('../ui/panels/issues/issueView');
  const done = statesForIssue(got.issue, meta.metadata).find((st) => st.category === 'done');
  if (!done) throw new Error('no Done state');
  const res = await trackers.updateIssue(connectionId, key, { stateId: done.id });
  if (!res?.ok) throw new Error(res?.error || 'refused');
  _ticketStates.set(`${connectionId}:${key}`, { at: Date.now(), category: 'done' });
  const st = got.issue?.state || {};
  return { from: { id: st.id || null, name: st.name || null, category: st.category || null }, to: { id: done.id, name: done.name || null, category: 'done' } };
}

/**
 * A tab as it is before the crew closes it: what reopening it in its topic
 * takes (the journal's `effects.tabs`, shared/autopilot-journal.js).
 */
function tabRecord(td, closed) {
  return {
    tabId: td?.tabId || null,
    cliSessionId: td?.claudeSessionId || null,
    cwd: td?.cwd || null,
    name: td?.name || null,
    topicId: td?.topic?.id || null,
    topicName: td?.topic?.name || null,
    topicRole: td?.topicRole || null,
    ticketRef: td?.ticketRef || null,
    ticketConnectionId: td?.ticketConnectionId || null,
    mode: td?.mode || null,
    projectId: projectIdOf(td),
    closed,
  };
}

/** The commit a deleted branch pointed at, from git's "Deleted branch x (was 1a2b3c4)." */
function deletedSha(output) {
  const m = /\(was ([0-9a-f]{7,40})\)/.exec(String(output || ''));
  return m ? m[1] : null;
}

/**
 * Do it: the tickets a session reported done over are moved to Done first,
 * then the sessions close, then each worktree they leave is cleaned and
 * removed: its processes stopped, its Compose stacks taken down, the worktree
 * removed (never forced), its branch deleted when git agrees it is merged.
 * A session whose ticket could not be moved stays open, its worktrees with
 * it: a closed session over an open ticket is the state the user turned down.
 */
async function land(plan, { settleMs = closeSettleMs } = {}) {
  const out = { moved: [], ticketErrors: [], closed: 0, refused: [], removed: [], kept: plan.sessions.flatMap((s) => s.kept), processes: 0, stacks: [], branches: [], branchesKept: [] };
  // What it changed, for the journal: enough to tell it and, later, to undo it.
  const effects = { tickets: [], tabs: [], worktrees: [], branches: [], stacks: [], processes: 0 };
  out.effects = effects;
  const TM = require('../ui/components/TerminalManager');
  const terminals = terminalsState().get().terminals;
  const closing = [];
  for (const s of plan.sessions) {
    let failed = false;
    for (const tk of s.ticketsOpen || []) {
      try {
        const moved = await moveToDone(tk);
        if (moved) {
          out.moved.push(tk.key);
          effects.tickets.push({ key: tk.key, connectionId: tk.connectionId || null, ref: tk.ref || null, from: moved.from, to: moved.to });
        }
      } catch (e) {
        console.error(`[AutopilotCrew] moving ${tk.key} to Done failed:`, e.message);
        out.ticketErrors.push(tk.key);
        failed = true;
      }
    }
    if (!failed) closing.push(s);
  }
  // The tab on screen closes last: closing it first would hand the screen to
  // one of the others about to close, through the tab on screen each time.
  const onScreen = (s) => String(s.tabId) === String(terminalsState().get().activeTerminal);
  // A session whose tab stays open keeps its worktree: a pilot refuses to
  // close while a session of its topic is open, and one may have opened
  // since the plan was made. Cleaning it then stopped the processes and
  // removed the worktree of a session still on screen.
  const open = new Set();
  for (const s of [...closing.filter((x) => !onScreen(x)), ...closing.filter(onScreen)]) {
    const id = [...terminals.keys()].find((k) => String(k) === String(s.tabId));
    if (id === undefined) continue;
    const before = terminals.get(id);
    try {
      const closed = TM.closeTerminal(id, { background: true, closedBy: 'ground-crew' }) !== false;
      // A refused close is kept in the journal as such: nothing to reopen.
      effects.tabs.push(tabRecord(before, closed));
      if (!closed) {
        open.add(s);
        out.refused.push(s.name);
        continue;
      }
      out.closed++;
    } catch (e) {
      open.add(s);
      console.error('[AutopilotCrew] closing a session failed:', e.message);
    }
  }
  for (const s of open) for (const wt of s.worktrees) out.kept.push({ dir: wt.dir, reason: 'open', error: null });
  const worktrees = closing.filter((s) => !open.has(s)).flatMap((s) => s.worktrees);
  if (worktrees.length && settleMs) await pause(settleMs);
  const git = api().git;
  for (const wt of worktrees) {
    if (!wt.remote) {
      const procs = await git.worktreeStopProcesses?.({ worktreePath: wt.dir }).catch(() => null);
      out.processes += procs?.stopped?.length || 0;
      effects.processes += procs?.stopped?.length || 0;
      const compose = await git.worktreeComposeDown?.({ worktreePath: wt.dir }).catch(() => null);
      out.stacks.push(...(compose?.projects || []));
      for (const project of compose?.projects || []) effects.stacks.push({ project, dir: wt.dir });
    }
    let res;
    try {
      res = await git.worktreeRemove({ projectPath: wt.projectPath, worktreePath: wt.dir, force: false });
    } catch (e) {
      res = { success: false, error: e.message };
    }
    if (!res?.success) {
      out.kept.push({ dir: wt.dir, reason: 'refused', error: res?.error || null });
      effects.worktrees.push({ dir: wt.dir, branch: wt.branch || null, projectPath: wt.projectPath || null, removed: false, remote: !!wt.remote });
      continue;
    }
    out.removed.push(wt.dir);
    effects.worktrees.push({ dir: wt.dir, branch: wt.branch || null, projectPath: wt.projectPath || null, removed: true, remote: !!wt.remote });
    if (!wt.branch) continue;
    const del = await git.deleteBranch?.({ projectPath: wt.projectPath, branch: wt.branch, force: false }).catch(() => null);
    if (del?.success) out.branches.push(wt.branch);
    else out.branchesKept.push(wt.branch);
    effects.branches.push({ name: wt.branch, sha: deletedSha(del?.output), projectPath: wt.projectPath || null, deleted: !!del?.success });
  }
  return out;
}

/** What it did, in one toast. */
function report(label, plan, out) {
  const done = [];
  if (out.moved.length) done.push(t('autopilot.land.moved', { keys: out.moved.join(', ') }));
  if (out.closed) done.push(t('autopilot.land.closed', { count: out.closed }));
  if (out.removed.length) done.push(t('autopilot.land.removed', { count: out.removed.length }));
  if (out.processes) done.push(t('autopilot.land.processes', { count: out.processes }));
  if (out.stacks.length) done.push(t('autopilot.land.stacks', { names: out.stacks.join(', ') }));
  if (out.branches.length) done.push(t('autopilot.land.branches', { count: out.branches.length }));
  const left = [...(out.left || []), ...(out.refused || [])];
  if (left.length) done.push(t('autopilot.land.leftOpen', { names: left.join(', ') }));
  const issues = [];
  if (out.ticketErrors.length) issues.push(t('autopilot.land.ticketErrors', { keys: out.ticketErrors.join(', ') }));
  if (out.kept.length) issues.push(t('autopilot.land.keptDirs', { dirs: out.kept.map((k) => k.dir.split(/[\\/]/).pop()).join(', ') }));
  if (out.branchesKept.length) issues.push(t('autopilot.land.branchesKept', { names: out.branchesKept.join(', ') }));
  try {
    require('../ui/components/Toast').showToast({
      type: issues.length ? 'warning' : 'success',
      title: t(plan.pilot ? 'autopilot.land.pilotTitle' : 'autopilot.land.finishedTitle', { agent: label, topic: plan.topic }),
      message: [...done, ...issues].join(' · '),
    });
  } catch (e) { /* no toast in tests without a DOM */ }
}

// ── The Mechanic ─────────────────────────────────────────────────────────────

const remoteUrlOf = (pr) => `https://${new URL(pr.url).host}/${pr.repo}`;

/**
 * What a pull request's state is, for "once per state": a red check,
 * conflicts or a base per head commit (a push is a new try); changes
 * requested per review, since the request stands until the reviewer looks
 * again, whatever the session pushes meanwhile.
 */
function prKey(pr, code) {
  if (code === 'changesRequested') {
    const reviews = (pr.reviews?.decisions || []).filter((d) => d.state === 'CHANGES_REQUESTED').map((d) => d.url || `${d.user}:${d.body || ''}`);
    return `pr:${pr.url}:review:${hash(reviews.sort().join('|'))}`;
  }
  return `pr:${pr.url}@${pr.headSha || pr.updatedAt || ''}:${code}`;
}

/** A session's pull requests that need it, most pressing first. */
function mechanicRows(td, overviewOf) {
  return sessionPrRows(overviewOf(td))
    .filter((r) => r.kind === 'pr' && r.pr?.url && r.pr.repo && MECHANIC_CODES.includes(r.verdict.code))
    .sort((a, b) => MECHANIC_CODES.indexOf(a.verdict.code) - MECHANIC_CODES.indexOf(b.verdict.code));
}

/** The checks failing on a base's head, or null when they could not be read. */
async function failingOnBase(pr, now = Date.now()) {
  const base = pr.baseRef || 'main';
  const cacheKey = `${pr.repo}@${base}`;
  const hit = _baseChecks.get(cacheKey);
  if (hit && now - hit.at < BASE_TTL_MS) return hit.failing;
  let failing = null;
  try {
    const res = await api()?.github?.checkRuns?.({ remoteUrl: remoteUrlOf(pr), ref: base });
    if (res?.success && res.authenticated !== false && !res.error) {
      failing = new Set((res.checkRuns || []).filter((c) => ['failure', 'timed_out'].includes(c.conclusion)).map((c) => c.name));
    }
  } catch (e) { /* unknown: the branch's failure is then assumed its own */ }
  _baseChecks.set(cacheKey, { at: now, failing });
  return failing;
}

/**
 * What the Mechanic would send for a row: the Git tab's own prompt, with the
 * log of the failing check or the reviewers' comments when GitHub gives them.
 * For a red check main fails too, `inherited` instead: nothing to send.
 */
/** A pull request's failing checks, and those main does not fail too: the branch's own. */
async function ownFailures(pr) {
  const failing = pr.checks?.failing || [];
  if (!failing.length) return { failing, own: failing };
  const onBase = await failingOnBase(pr);
  return { failing, own: onBase ? failing.filter((c) => !onBase.has(c.name)) : failing };
}

/**
 * A pull request opened outside its session with no worktree here carrying
 * its branch: only the remote session it comes from can fix it.
 */
const fixedElsewhere = (row) => !!(row.viaTicket || row.viaRemote) && !row.ws && !row.pr?.localDir;

/**
 * The Mechanic's relay to remote sessions is off in this project: the user
 * hears about the pull request, once per state, and no session is asked.
 * Not for a failure main has too, which is not the branch's to fix.
 */
async function notifyUser(store, row, tabId, td, agent, projectId) {
  // Its own key: once the relay is back on, the same state is proposed.
  const key = `notify:${prKey(row.pr, row.verdict.code)}`;
  if (settled(store, key) || _notifying.has(key)) return;
  _notifying.add(key);
  try {
    if (row.verdict.code === 'ciFailed') {
      const { failing, own } = await ownFailures(row.pr);
      if (failing.length && !own.length) return;
    }
    settle(key);
    const { verdictText } = require('../ui/components/chat/sessionPrs');
    const session = td.name || td.project?.name || '';
    // A notification holds a line each: what is wrong in the title, whose it is below.
    const origin = row.pr.remote?.sessionId
      ? t('chat.git.viaRemote', { id: row.pr.remote.sessionId.slice(0, 8) })
      : row.viaTicket?.key ? t('chat.git.viaTicket', { key: row.viaTicket.key }) : '';
    const title = t('autopilot.mechanic.notifyTitle', { number: row.pr.number, verdict: verdictText(row.verdict) });
    const body = [session, origin].filter(Boolean).join(' · ');
    const entry = {
      kind: 'pr',
      proposal: { code: row.verdict.code, session, check: row.verdict.params?.name || null, base: row.pr.baseRef || 'main', pr: { number: row.pr.number, title: row.pr.title || '', url: row.pr.url } },
      tabId: td.tabId || null,
      subject: `#${row.pr.number} ${row.pr.title || ''}`.trim(),
    };
    api()?.autopilot?.crewNotified?.({ projectId, agentId: agent.id, key, entry });
    if (!_notify('info', title, body, tabId)) {
      try {
        require('../ui/components/Toast').showToast({ type: 'info', title, message: body });
      } catch (e) { /* no toast in tests without a DOM */ }
    }
  } finally {
    _notifying.delete(key);
  }
}

async function mechanicPlan(row) {
  const { pr, verdict } = row;
  const dir = row.ws?.dir || null;
  const prompts = require('../ui/components/chat/sessionPrs');
  const base = pr.baseRef || 'main';
  if (verdict.code === 'conflicts') return { prompt: prompts.conflictsPrompt({ pr, dir }) };
  if (verdict.code === 'behind') return { prompt: prompts.behindPrompt({ pr, dir }) };
  if (verdict.code === 'changesRequested') {
    let comments = null;
    try {
      const res = await api().github.prComments({ remoteUrl: remoteUrlOf(pr), pullNumber: pr.number });
      if (res?.success && res.authenticated !== false && !res.error) comments = res.comments || [];
    } catch (e) { /* the prompt points at the pull request instead */ }
    return { prompt: prompts.reviewPrompt({ pr, comments, dir }) };
  }
  const { failing, own } = await ownFailures(pr);
  if (failing.length && !own.length) return { inherited: { base, checks: failing.map((c) => c.name) } };
  const check = own.find((c) => c.jobId) || own[0] || { name: verdict.params?.name || 'CI' };
  let logs = null;
  if (check.jobId) {
    try {
      const res = await api().github.jobLogs(remoteUrlOf(pr), check.jobId);
      logs = res?.logs || null;
    } catch (e) { /* the prompt points at the check instead */ }
  }
  const { fixPrompt } = require('../ui/components/chat/gitTab');
  return { prompt: fixPrompt({ pr, check, logs, dir }), check: check.name };
}

/** Send a prompt to a session as an agent would (tab_send): the user's focus stays put. */
/**
 * Send the Mechanic's prompt to its session, framed as the Autopilot's
 * (chat/relayedReports.js, `sender="agent"`): sent bare, it read as the
 * user's own message, to the session and in the chat.
 * @param {Object} plan
 * @param {string} agent the agent's name, as the frame says it
 */
function sendPrompt(plan, agent) {
  const terminals = terminalsState().get().terminals;
  const entry = [...terminals.entries()].find(([id]) => String(id) === String(plan.tabId));
  const td = entry?.[1];
  if (!td || isBusy(td)) return false;
  const text = require('../ui/components/chat/relayedReports').formatMessage({ text: plan.prompt, sender: 'agent', from: agent || t('autopilot.template.mechanic.name') });
  if (td.tabId) {
    const res = require('../ui/components/TerminalManager').sendToTab(td.tabId, text, { background: true });
    return res?.ok === true;
  }
  if (typeof td.chatView?.sendMessage !== 'function') return false;
  td.chatView.sendMessage(text, [], [], { background: true });
  return true;
}

function mechanicProposal(key, row, tabId, td, agent, projectId, plan) {
  return {
    requestId: key,
    projectId,
    agentId: agent.id,
    template: agent.template,
    agentName: agent.name || null,
    kind: 'pr',
    status: plan.inherited ? 'inherited' : 'ready',
    held: null,
    proposal: {
      decision: plan.inherited ? 'inherited' : 'send',
      code: row.verdict.code,
      session: td.name || td.project?.name || '',
      check: plan.check || null,
      base: row.pr.baseRef || 'main',
      inherited: plan.inherited || null,
      pr: { number: row.pr.number, title: row.pr.title || '', url: row.pr.url },
    },
    plan: { ...plan, tabId },
    at: Date.now(),
  };
}

/** The Mechanic's proposal standing for a pull request, or null: the board's PR line shows it. */
function proposalForPr(url) {
  return url ? crewProposals().find((p) => p.kind === 'pr' && p.proposal?.pr?.url === url) || null : null;
}

/**
 * The journal line for a crew proposal: its kind, what it proposes, the tab
 * it is about (by its stable id, which survives a restart), held or not.
 */
function journalEntry(p) {
  const id = p.plan?.tabId ?? p.plan?.sessions?.[0]?.tabId ?? null;
  const td = id != null ? terminalsState().get().terminals.get(id) : null;
  return {
    kind: p.kind,
    proposal: p.proposal,
    tabId: td?.tabId || null,
    held: p.held || null,
    subject: p.kind === 'pr' ? (p.proposal?.pr ? `#${p.proposal.pr.number} ${p.proposal.pr.title || ''}`.trim() : null) : (p.proposal?.topic || null),
  };
}

/**
 * The journal entry for a landing once done: its sessions are closed by
 * then, so the tab it is about is the first one closed, and what it changed
 * goes with it (land's `effects`).
 */
function landedEntry(p, out) {
  const entry = journalEntry(p);
  const first = out?.effects?.tabs?.[0]?.tabId || null;
  return { ...entry, tabId: entry.tabId || first, effects: out?.effects || null };
}

/** What the Mechanic waits to do on a pull request, its session being at work; null if nothing. */
function mechanicWaits(url) {
  return (url && _mechanicWaiting.get(url)) || null;
}

/** Sources of a ticket link that make the ticket the session's own task, not one of those it planned. */
const OWN_TICKET_SOURCES = ['start', 'manual', 'branch', 'pr'];

/**
 * How closely a session holds a pull request, lowest first: it opened it or
 * carries its branch, then it drives the remote session the pull request
 * comes from (only it can ask that session for the fix), then it was started
 * from (or given) the ticket the pull request is attached to, then the
 * ticket is otherwise linked to it (one it created and handed on, say), and
 * last a ticket it only read: a pilot reads the tickets of other topics too.
 * A topic's pilot comes after the other sessions at each step: it plans the
 * work, its sessions do it.
 */
function claimRank(row, td) {
  const via = row.viaTicket;
  let base = 3;
  if (!via && !row.viaRemote) base = 0;
  else if (row.pr?.remote?.sessionId) base = 1;
  else if (via && OWN_TICKET_SOURCES.includes(via.source)) base = 2;
  else if (via?.read) base = 4;
  return base * 2 + (td?.topicRole === 'pilot' ? 1 : 0);
}

/** The lowest rank a tab holds a pull request at through a ticket alone (claimRank). */
const TICKET_RANK = 2 * 2;

const watchedByMechanic = (store, td) => td?.mode === 'chat' && !!td.claudeSessionId && !!A.agentFor(store, projectIdOf(td), 'pr');

/** Ticket key, lowercased -> the first tab the Mechanic watches that was started from that ticket. */
function ticketTabs(store, terminals) {
  const out = new Map();
  for (const [tabId, td] of terminals) {
    if (!td?.ticketRef || !watchedByMechanic(store, td)) continue;
    const ref = String(td.ticketRef);
    const key = ref.slice(ref.indexOf(':') + 1).toLowerCase();
    if (key && !out.has(key)) out.set(key, tabId);
  }
  return out;
}

/**
 * Which tab answers for each pull request the Mechanic would act on: the one
 * that holds it most closely, the first of them on a tie. A pull request is
 * one fix, sent to one session, whichever tabs show it.
 *
 * One reached through a ticket alone is the tab started from that ticket,
 * whenever one is open, even before its overview shows the pull request:
 * each tab reads its tickets from the tracker on its own, at most every
 * five minutes and failures included, so a pilot whose read landed first
 * answered for its session's pull request, and a pilot of another topic
 * holding the ticket as well could too (2026-12-18: 4 of 19 notifications).
 * Until that tab's overview has it, nobody answers: the next pass does.
 */
function mechanicOwners(store, terminals, overviewOf) {
  const owners = new Map();
  const startedFrom = ticketTabs(store, terminals);
  for (const [tabId, td] of terminals) {
    if (!watchedByMechanic(store, td)) continue;
    for (const row of mechanicRows(td, overviewOf)) {
      const rank = claimRank(row, td);
      const holder = rank >= TICKET_RANK && row.viaTicket?.key ? startedFrom.get(String(row.viaTicket.key).toLowerCase()) : undefined;
      if (holder !== undefined && String(holder) !== String(tabId)) continue;
      const best = owners.get(row.pr.url);
      if (!best || rank < best.rank) owners.set(row.pr.url, { rank, tabId });
    }
  }
  return owners;
}

/** One pass of the Mechanic over the resting chat sessions. */
async function evaluateMechanic(store, terminals, overviewOf, standing, now) {
  const waiting = new Set();
  const owners = mechanicOwners(store, terminals, overviewOf);
  const ownRows = (tabId, td) => mechanicRows(td, overviewOf).filter((row) => String(owners.get(row.pr.url)?.tabId) === String(tabId));
  for (const [tabId, td] of terminals) {
    if (td?.mode !== 'chat' || !td.claudeSessionId) continue;
    const projectId = projectIdOf(td);
    const agent = A.agentFor(store, projectId, 'pr');
    if (!agent) continue;
    // Relay to remote sessions off here: what only one could fix is the
    // user's to hear about, whether this session rests or not.
    const relays = A.relaysToRemote(agent);
    const rowsOf = (id, d) => ownRows(id, d).filter((row) => relays || !fixedElsewhere(row));
    if (!relays) {
      for (const row of ownRows(tabId, td)) if (fixedElsewhere(row)) await notifyUser(store, row, tabId, td, agent, projectId);
    }
    // A session at work is on it already; it is looked at again once it
    // rests. Meanwhile the board says the Mechanic waits for that, and the
    // journal hears it once per state, so it reads as on it, not idle. A
    // session its pilot put on hold waits the same way: a fix sent now would
    // be the change it was told not to make (terminal/sessionHold.js).
    if (isBusy(td) || td.onHold) {
      for (const row of rowsOf(tabId, td)) {
        const key = prKey(row.pr, row.verdict.code);
        if (settled(store, key) || !row.pr?.url) continue;
        waiting.add(row.pr.url);
        _mechanicWaiting.set(row.pr.url, { code: row.verdict.code, agentId: agent.id, template: agent.template, agentName: agent.name || null });
        if (!_waitNoted.has(key)) {
          _waitNoted.add(key);
          api()?.autopilot?.crewWaiting?.({ projectId, agentId: agent.id, key, entry: { kind: 'pr', proposal: { code: row.verdict.code, session: td.name || '', pr: { number: row.pr.number, title: row.pr.title || '', url: row.pr.url } }, tabId: td.tabId || null, subject: `#${row.pr.number} ${row.pr.title || ''}`.trim() } });
        }
      }
      continue;
    }
    let sent = false;
    for (const row of rowsOf(tabId, td)) {
      const key = prKey(row.pr, row.verdict.code);
      if (settled(store, key)) continue;
      standing.add(key);
      let p = proposalFor(key);
      // Main's red may have cleared: an inherited failure is looked at again.
      // A session that holds the pull request more closely, its overview read
      // since, takes over a proposal made for another.
      if (!p || (p.status === 'inherited' && now - p.at > BASE_TTL_MS) || String(p.plan?.tabId) !== String(tabId)) {
        p = mechanicProposal(key, row, tabId, td, agent, projectId, await mechanicPlan(row));
        setProposal(p);
        if (p.status === 'ready' && !_counted.has(key)) {
          _counted.add(key);
          api()?.autopilot?.crewRecord?.({ projectId, agentId: agent.id, outcome: 'proposed', key, entry: journalEntry(p) });
        }
      }
      // One prompt at a time: the session works on it, the next waits for it to rest.
      if (p.status !== 'ready' || agent.mode !== 'auto' || sent) continue;
      if (A.handledSince(store.log, agent.id, now - HOUR_MS) >= A.AUTO_CAP_PER_HOUR) {
        if (p.held?.reason !== 'cap') setProposal({ ...p, held: { reason: 'cap', cap: A.AUTO_CAP_PER_HOUR } });
        continue;
      }
      if (!sendPrompt(p.plan, labelOf(agent))) continue;
      sent = true;
      settle(key);
      dropProposal(key);
      standing.delete(key);
      api()?.autopilot?.crewHandled?.({ projectId, agentId: agent.id, kind: 'pr', proposal: { decision: 'send', code: p.proposal.code, session: p.proposal.session, check: p.proposal.check, base: p.proposal.base, pr: p.proposal.pr }, key, entry: journalEntry(p) });
      reportSent(labelOf(agent), p);
    }
  }
  for (const url of [..._mechanicWaiting.keys()]) if (!waiting.has(url)) _mechanicWaiting.delete(url);
}

function reportSent(label, p) {
  try {
    require('../ui/components/Toast').showToast({
      type: 'info',
      title: t('autopilot.mechanic.sent', { agent: label, session: p.proposal.session }),
      message: `#${p.proposal.pr.number} ${p.proposal.pr.title}`,
    });
  } catch (e) { /* no toast in tests without a DOM */ }
}

// ── The Navigator: a topic that stalled ──────────────────────────────────────

const pilotOfTopic = (tabs) => tabs.find(([, td]) => td.topicRole === 'pilot') || null;

/**
 * Who each session of a topic owes its word to, grouped: the topic's pilot
 * for the sessions it leads, and each sub-pilot (terminal/topics.js
 * reportsToLead) for those it opened and briefed, unless the topic's pilot
 * gave one work of its own since. The pilot's group comes first and keeps
 * its key as it was, so a stall already told before sub-pilots existed is
 * not told again.
 * @returns {Array<{ lead: [any, Object], sub: boolean, tabs: Array<[any, Object]> }>}
 */
function leadGroups(tabs, terminals) {
  const { reportsToLead } = require('../ui/components/terminal/topics');
  const pilot = pilotOfTopic(tabs);
  const groups = new Map();
  if (pilot) groups.set(String(pilot[0]), { lead: pilot, sub: false, tabs: [pilot] });
  for (const entry of tabs) {
    const leadId = reportsToLead(terminals, entry[0]);
    if (leadId == null) {
      if (pilot && entry !== pilot) groups.get(String(pilot[0])).tabs.push(entry);
      continue;
    }
    const key = String(leadId);
    if (!groups.has(key)) {
      const leadEntry = tabs.find(([id]) => String(id) === key);
      if (!leadEntry) continue;
      groups.set(key, { lead: leadEntry, sub: leadEntry !== pilot, tabs: [leadEntry] });
    }
    groups.get(key).tabs.push(entry);
  }
  return [...groups.values()];
}

/** The proposal's own words: what the suggestion line and the day's log show. */
function stallProposalOf(plan) {
  return { decision: 'relay', topic: plan.topic, topicId: plan.topicId, sessions: plan.sessions.map((s) => s.name) };
}

/**
 * Tell the pilot, in one message for every session it waits on. Not once the
 * pilot moved meanwhile: it may be on it already, and the next pass says.
 * @returns {boolean} whether it went
 */
function relay(plan, now = Date.now()) {
  const pilot = terminalsState().get().terminals.get(plan.pilotId);
  if (!pilot?.tabId || !Stalls.pilotRests(pilot, now)) return false;
  const text = Stalls.messageFor(plan.sessions.map((s) => ({ name: s.name, tab: s.stableTabId, restedAt: s.restedAt, excerpt: s.excerpt })), now);
  const res = require('../ui/components/TerminalManager').sendToTab(pilot.tabId, text, { background: true });
  if (res?.ok !== true) return false;
  // Told for them: the pilot has their word now, and it decides what follows.
  for (const s of plan.sessions) Stalls.answered(s.tabId);
  return true;
}

function reportRelayed(label, plan) {
  try {
    require('../ui/components/Toast').showToast({
      type: 'info',
      title: t('autopilot.stall.sent', { agent: label, sessions: plan.sessions.map((s) => `“${s.name}”`).join(', ') }),
      message: plan.topic || '',
      action: t('pilotReports.show'),
      onAction: () => require('../ui/components/TerminalManager').revealTab?.(plan.pilotId),
    });
  } catch (e) { /* no toast in tests without a DOM */ }
}

/**
 * One pass of the Navigator over the topics: the ones that stalled on their
 * pilot, or on a sub-pilot, for the sessions each of them leads.
 */
async function evaluateStalls(store, terminals, standing, now) {
  const { listTopics, isClaudeSession } = require('../ui/components/terminal/topics');
  for (const topic of listTopics(terminals)) {
    const tabs = topic.tabIds.map((id) => [id, terminals.get(id)]).filter(([, td]) => td && isClaudeSession(td));
    for (const group of leadGroups(tabs, terminals)) await evaluateStall(store, topic, group, standing, now);
  }
}

/** One lead and the sessions it leads: told when they stalled on it. */
async function evaluateStall(store, topic, { lead: pilot, sub, tabs }, standing, now) {
  const projectId = projectIdOf(pilot[1]);
  const agent = A.agentFor(store, projectId, A.STALL_KIND);
  if (!agent) return;
  const stalled = Stalls.stalledIn(tabs, pilot, now);
  if (!stalled.length) return;
  // A sub-pilot's stalls are its own: told to it, under a key of their own.
  const key = sub
    ? `stalled:${topic.id}@${sessionKeyOf(pilot[0], pilot[1])}:${hash(Stalls.stateOf(stalled))}`
    : `stalled:${topic.id}:${hash(Stalls.stateOf(stalled))}`;
  if (settled(store, key)) return;
  standing.add(key);
  let p = proposalFor(key);
  if (!p) {
    const sessions = [];
    for (const [id, td] of stalled) {
      sessions.push({ tabId: id, stableTabId: td.tabId || null, name: td.name || '', restedAt: td.restedAt, excerpt: await Stalls.lastWords(td) });
    }
    const plan = { topicId: topic.id, topic: topic.name, pilotId: pilot[0], pilotName: pilot[1].name || '', sessions };
    p = {
      requestId: key,
      projectId,
      agentId: agent.id,
      template: agent.template,
      agentName: agent.name || null,
      kind: A.STALL_KIND,
      status: 'ready',
      held: null,
      proposal: stallProposalOf(plan),
      plan,
      at: now,
    };
    setProposal(p);
    if (!_counted.has(key)) {
      _counted.add(key);
      api()?.autopilot?.crewRecord?.({ projectId, agentId: agent.id, outcome: 'proposed', key, entry: journalEntry(p) });
    }
  }
  if (agent.mode !== 'auto') return;
  if (A.handledSince(store.log, agent.id, now - HOUR_MS) >= A.AUTO_CAP_PER_HOUR) {
    if (p.held?.reason !== 'cap') setProposal({ ...p, held: { reason: 'cap', cap: A.AUTO_CAP_PER_HOUR } });
    return;
  }
  if (!relay(p.plan, now)) return;
  settle(key);
  dropProposal(key);
  standing.delete(key);
  api()?.autopilot?.crewHandled?.({ projectId, agentId: agent.id, kind: A.STALL_KIND, proposal: p.proposal, key, entry: journalEntry(p) });
  reportRelayed(labelOf(agent), p.plan);
}

// ── The Navigator: a result nobody read ──────────────────────────────────────
//
// A finished session whose last result nobody read held its closing for the
// user, in AUTO too. A session a pilot briefs finishes off screen by nature:
// in one project 33 of the Ground crew's 41 holds over two days were that
// one, and it closed 3 sessions by itself (2026-12-13).
//
// For a session of a topic with a pilot (the sub-pilot that leads it, else
// the topic's), that result is first the pilot's:
//   - it reported done or ready in that turn (`reportedAt`): the pilot has
//     it, and nothing holds;
//   - otherwise the Navigator watching the topic reads its last message
//     (AutopilotService.triageResult, on its model, once per turn). Routine:
//     nothing holds. Something the pilot must know: that line goes to the
//     pilot, counted in the Navigator's hourly cap, and then nothing holds.
// A session with no pilot is the user's: its unread result still waits for
// them. So does one while its reading runs or after it failed, and a line
// the cap or a pilot waiting on the user keeps from going yet.

/** `${session}@${turn}` -> { state: 'pending'|'quiet'|'important'|'told'|'failed', line? } */
const _readings = new Map();

/** One reading per turn: the turn's end names it. */
const readingKey = (id, td) => `${sessionKeyOf(id, td)}@${td.restedAt || td.unseenResultAt || ''}`;

/** Have the Navigator read a session's last message; the next pass looks at what it found. */
function startReading(key, td, agent, projectId) {
  _readings.set(key, { state: 'pending' });
  (async () => {
    let next = { state: 'failed' };
    try {
      const text = await Stalls.lastWords(td, A.TRIAGE_TEXT_MAX);
      const res = text ? await api()?.autopilot?.triageResult?.({ projectId, agentId: agent.id, session: td.name || '', text }) : null;
      if (res?.success) next = res.important ? { state: 'important', line: res.line } : { state: 'quiet' };
    } catch (e) { /* unread it stays, for the user */ }
    if (_readings.get(key)?.state === 'pending') _readings.set(key, next);
    soon();
  })();
}

/** Pass the line on to the pilot, in the background; not while the pilot waits on the user. */
function tellPilot(pilotTd, td, line) {
  if (!pilotTd?.tabId || pilotTd.pendingPermission) return false;
  const { formatReport } = require('../ui/components/chat/relayedReports');
  const text = formatReport({
    kind: 'result',
    from: td.name || td.tabId || '',
    tab: td.tabId || '',
    lines: [
      'It finished and the Ground crew is closing it. Nobody read its last message, and the Navigator found this in it for you:',
      `> ${line}\n`,
      'Take it up, or tell the user. Its conversation stays on disk if you need more of it.',
    ],
  });
  const res = require('../ui/components/TerminalManager').sendToTab(pilotTd.tabId, text, { background: true });
  return res?.ok === true;
}

/**
 * Whether a finished session's unread result still holds its closing in
 * AUTO. Starts the Navigator's reading when there is none for this turn yet,
 * and passes an important line on to the pilot.
 * @param {[any, Object]|null} pilot the session the finished one reports to
 */
function unreadHolds(store, topic, [id, td], pilot, now) {
  if (!td.unseenResultAt) return false;
  if (!pilot || pilot[1] === td) return true;
  if (td.reportedAt) return false;
  const projectId = projectIdOf(td);
  const agent = A.agentFor(store, projectId, A.STALL_KIND);
  if (!agent) return true;
  const key = readingKey(id, td);
  const reading = _readings.get(key);
  if (!reading) {
    startReading(key, td, agent, projectId);
    return true;
  }
  if (reading.state === 'quiet' || reading.state === 'told') return false;
  if (reading.state !== 'important') return true;
  if (A.handledSince(store.log, agent.id, now - HOUR_MS) >= A.AUTO_CAP_PER_HOUR) return true;
  if (!tellPilot(pilot[1], td, reading.line)) return true;
  _readings.set(key, { ...reading, state: 'told' });
  const proposal = { decision: 'result', topic: topic.name, topicId: topic.id, sessions: [td.name || ''], line: reading.line };
  api()?.autopilot?.crewHandled?.({ projectId, agentId: agent.id, kind: A.STALL_KIND, proposal, entry: { kind: A.STALL_KIND, proposal, tabId: td.tabId || null, subject: topic.name, decisionKey: `result:${key}` } });
  return false;
}

// ── Proposals ────────────────────────────────────────────────────────────────

function crewProposals() {
  return Object.values(autopilotState.get().proposals || {}).filter((p) => A.CREW_KINDS.includes(p.kind));
}

/**
 * The crew's proposals about one session, by its terminal id: the Mechanic's
 * for its pull requests, the Ground crew's that close it. A topic's pilot
 * also gets the Ground crew's close of its topic's sessions: it is where the
 * user follows the topic, and the sessions closed may not be looked at again.
 * A sub-pilot (terminal/topics.js leadOf) gets the same for the sessions it
 * leads: the Ground crew's close of them, and the Navigator's word that they
 * stalled on it, which it is the one to be told.
 */
function proposalsForTab(id) {
  if (id == null) return [];
  const same = (x) => x != null && String(x) === String(id);
  const terminals = terminalsState().get().terminals;
  const td = terminals?.get?.(id);
  const piloted = td?.topicRole === 'pilot' ? td.topic?.id : null;
  const led = new Set(require('../ui/components/terminal/topics').ledChildren(terminals, id).map(String));
  return crewProposals().filter((p) => same(p.plan?.tabId)
    || (p.plan?.sessions || []).some((s) => same(s.tabId))
    || (piloted && (p.kind === 'landed' || p.kind === A.STALL_KIND) && p.plan?.topicId === piloted)
    || (p.kind === A.STALL_KIND && same(p.plan?.pilotId))
    || (p.kind === 'landed' && led.size > 0 && (p.plan?.sessions || []).some((s) => led.has(String(s.tabId)))));
}

function setProposal(p) {
  autopilotState.set({ proposals: { ...autopilotState.get().proposals, [p.requestId]: p } });
}

function dropProposal(requestId) {
  const proposals = { ...autopilotState.get().proposals };
  if (!(requestId in proposals)) return;
  delete proposals[requestId];
  autopilotState.set({ proposals });
}

const labelOf = (agent) => agent.name || t(`autopilot.template.${agent.template}.name`);

/** The crew's proposal standing for a topic, or null: the board's card shows it. */
function proposalForTopic(topicId) {
  return crewProposals().find((p) => p.kind === 'landed' && p.proposal?.topicId === topicId) || null;
}

/** The Navigator's proposal to tell a topic's pilot about a stall, or null: the board's card shows it too. */
function stallForTopic(topicId) {
  return crewProposals().find((p) => p.kind === A.STALL_KIND && p.proposal?.topicId === topicId) || null;
}

// ── A finished session is not woken ──────────────────────────────────────────

/**
 * The Ground crew's standing proposal to close a session, by its terminal id,
 * or null. The session is then finished by the crew's own rule (finishedBy)
 * and open only until the user confirms, or in AUTO until what holds it
 * clears. A session the user unticked, or whose proposal they dismissed, has
 * none: keeping it open was their call, and more work may be why.
 * @returns {{ proposal: Object, session: Object }|null}
 */
function finishedSession(id) {
  if (id == null) return null;
  for (const p of crewProposals()) {
    if (p.kind !== 'landed' || p.status !== 'ready' || p.plan?.pilot) continue;
    const session = pickPlan(p.plan, p.excluded).plan.sessions.find((s) => String(s.tabId) === String(id));
    if (session) return { proposal: p, session };
  }
  return null;
}

/** Why a session is finished, as an agent reads it. */
function finishedWhy(s) {
  if (s.why === 'tickets') {
    const keys = s.tickets?.length ? ` (${s.tickets.join(', ')})` : '';
    return `its tickets${keys} are all done or canceled and none of its pull requests is open`;
  }
  if (s.why === 'prs') return 'it has no ticket and its pull requests are all merged or closed';
  if (s.why === 'ready') return 'it has no ticket, the pull requests it reported ready to its pilot have all landed, and it has taken no turn since';
  if (s.why === 'report' || s.why === 'reportTicketOpen') return 'it reported its work done to its pilot and has taken no turn since';
  return 'its work is over';
}

/** What an agent that sent a finished session work is told: the tool's error. */
function refusalText({ session }) {
  const name = session.name ? `"${session.name}"` : 'This session';
  return `Not sent: ${name} is finished: ${finishedWhy(session)}. The Ground crew has proposed to the user to close it, so it is about to be closed. `
    + 'Resuming it would reload its whole conversation for nothing. If work remains for it, open a new session with a brief '
    + '(terminal_create, then tab_send to the new tab) instead, and do not send to this tab again.';
}

/**
 * Bring a finished session's closing back to the user, at the moment an
 * agent tried to wake it: the proposal says so on its card (the session's
 * tab, its pilot's, the board), and a toast leads to it. The proposal is
 * left to the user: nothing here confirms it or switches the crew to AUTO.
 */
function raise(hit, now = Date.now()) {
  const p = proposalFor(hit.proposal.requestId);
  if (!p) return;
  // Every session an agent tried to wake, by name: a pilot resuming its topic tries them all.
  const name = hit.session.name || '';
  const sessions = [...new Set([...(p.raised?.sessions || []), name].filter(Boolean))];
  setProposal({ ...p, raised: { at: now, sessions } });
  try {
    require('../ui/components/Toast').showToast({
      type: 'warning',
      title: t('autopilot.land.refusedTitle', { session: hit.session.name || '' }),
      message: t('autopilot.land.refusedBody', { agent: p.agentName || t(`autopilot.template.${p.template}.name`), topic: p.plan?.topic || '' }),
      action: t('autopilot.land.refusedShow'),
      onAction: () => require('../ui/components/TerminalManager').revealTab?.(hit.session.tabId),
    });
  } catch (e) { /* no toast in tests without a DOM */ }
}

/**
 * Called before an agent's message reaches a session (tab_send,
 * terminal_send_command): for a session the Ground crew found finished, the
 * refusal the agent gets instead, and its closing raised to the user. Null
 * when the message may go.
 *
 * Waking a finished session left open resumes a conversation of several
 * hundred thousand tokens, whose cache has expired after a pause, only for it
 * to find its work over. Its other wakers need no check: the Mechanic only
 * prompts over an open pull request and a dated wait keeps a session out of
 * finishedBy, so neither ever meets a finished one, and a question the
 * Navigator answers holds its session at work.
 * @returns {string|null}
 */
function refuseSend(id) {
  const hit = finishedSession(id);
  if (!hit) return null;
  raise(hit);
  return refusalText(hit);
}

// ── The watch ────────────────────────────────────────────────────────────────

/**
 * Look at every session and topic once: propose, act alone, or let a
 * proposal go when what it was about moved on. Reads no pull request itself
 * (tick() does).
 */
async function evaluate(now = Date.now()) {
  const { store } = autopilotState.get();
  if (!store) return;
  const terminals = terminalsState().get().terminals;
  const overviewOf = board().overviewOf;
  const standing = new Set();

  await evaluateMechanic(store, terminals, overviewOf, standing, now);
  await evaluateStalls(store, terminals, standing, now);

  const activeId = terminalsState().get().activeTerminal;
  const { listTopics, isClaudeSession, ledChildren, reportsToLead } = require('../ui/components/terminal/topics');
  for (const topic of listTopics(terminals)) {
    // A plain terminal in a topic is the topic's tool, not a session whose
    // work ends: it neither waits to be closed nor keeps the pilot open.
    const tabs = topic.tabIds.map((id) => [id, terminals.get(id)]).filter(([, td]) => td && isClaudeSession(td));
    if (!tabs.length) continue;
    const projectId = projectIdOf(tabs[0][1]);
    const agent = A.agentFor(store, projectId, 'landed');
    if (!agent) continue;
    const inTopic = new Set(topic.tabIds.map(String));
    const elsewhere = [...terminals.entries()].filter(([id]) => !inTopic.has(String(id))).map(([, td]) => td);
    const pilot = tabs.find(([, td]) => td.topicRole === 'pilot') || null;

    // A finish read from a report carries that report: dismissed once, it
    // comes back when the session reports done (or ready) again after more work.
    const reportOf = (td, done) => (done.why.startsWith('report') ? `@${td.doneReportAt}` : done.why === 'ready' ? `@${td.reportedAt}` : '');
    const stateOf = ([id, td, done]) => `${sessionKeyOf(id, td)}=${urlsOf(done.rows).join(',')}${reportOf(td, done)}`;

    // The sessions whose work is over and that rest: never the pilot.
    const finished = [];
    let untracked = 0;
    let ticketOpen = 0;
    for (const [id, td] of tabs) {
      // A session on hold until a date, or until its pilot writes again, has
      // its next step ahead of it, whatever its tickets say.
      if (td === pilot?.[1] || isBusy(td) || td.wait || td.onHold) continue;
      // A sub-pilot is not done while sessions it leads are open: closing it
      // would hand their reports back to the topic's pilot mid-work.
      if (ledChildren(terminals, id).length) continue;
      const done = await finishedBy(td, overviewOf, now);
      if (!done) continue;
      // Unticked on an earlier proposal: the user keeps it open in this state.
      if (settled(store, keepKeyOf(topic.id, stateOf([id, td, done])))) continue;
      finished.push([id, td, done]);
      if ((done.why === 'prs' || done.why === 'ready') && !quietSinceLanding(td, done.rows, now)) untracked++;
      if (done.why === 'reportTicketOpen') ticketOpen++;
    }
    if (finished.length) {
      const key = `finished:${topic.id}:${hash(finished.map(stateOf).sort().join('|'))}`;
      if (!settled(store, key)) {
        standing.add(key);
        const existing = proposalFor(key);
        const makePlan = async () => ({
          topicId: topic.id,
          topic: topic.name,
          sessions: finished.map((f) => ({ ...sessionPlan(f[0], f[1], overviewOf, elsewhere, f[2]), keepKey: keepKeyOf(topic.id, stateOf(f)) })),
        });
        if (agent.mode === 'auto') {
          // An unread result is read once nothing else holds the closing, so
          // the pilot hears of it when the session is about to go.
          // Its pilot is the session that leads it (a sub-pilot), else the
          // topic's: the one its done would go to (topics.js reportsToLead).
          const pilotOf = (id) => {
            const lead = reportsToLead(terminals, id);
            return lead != null && terminals.get(lead) ? [lead, terminals.get(lead)] : pilot;
          };
          const unread = ticketOpen || untracked ? 0 : finished.filter((f) => unreadHolds(store, topic, f, pilotOf(f[0]), now)).length;
          // A session's word that its work is over, against a ticket still
          // open: the user settles which is right. Only proposed.
          // Without a ticket, merged pull requests are all that says the work
          // is over, and a session may open another one: only proposed until
          // it has stayed quiet since its last merge (quietSinceLanding).
          const held = ticketOpen ? { reason: 'ticketOpen', count: ticketOpen }
            : untracked ? { reason: 'noTicket', count: untracked }
            : unread ? { reason: 'unread', count: unread }
            : finished.some(([id]) => String(id) === String(activeId)) ? { reason: 'active' }
              : A.handledSince(store.log, agent.id, now - HOUR_MS) >= A.AUTO_CAP_PER_HOUR ? { reason: 'cap', cap: A.AUTO_CAP_PER_HOUR }
                : null;
          if (held) {
            if (existing?.held?.reason !== held.reason) await propose(key, await makePlan(), agent, projectId, held);
          } else {
            // What the user unticked while it was held stays open.
            const { plan, keep } = pickPlan(existing?.plan || await makePlan(), existing?.excluded);
            const seenKeys = keep.map((s) => s.keepKey).filter(Boolean);
            settle(key);
            seenKeys.forEach(settle);
            dropProposal(key);
            standing.delete(key);
            if (plan.sessions.length) {
              const out = await land(plan);
              api()?.autopilot?.crewHandled?.({ projectId, agentId: agent.id, kind: 'landed', proposal: proposalOf(plan), key, seenKeys, entry: landedEntry({ kind: 'landed', proposal: proposalOf(plan), plan }, out) });
              report(labelOf(agent), plan, { ...out, left: keep.map((s) => s.name) });
            } else {
              // All unticked: kept as a Dismiss would.
              api()?.autopilot?.crewRecord?.({ projectId, agentId: agent.id, outcome: 'rejected', key, seenKeys, entry: journalEntry(existing) });
            }
          }
        } else if (!existing) {
          await propose(key, await makePlan(), agent, projectId, null);
        }
      }
    }

    // The pilot, once it is the only session left and its work is over: only ever proposed.
    if (pilot && tabs.length === 1 && !isBusy(pilot[1]) && !pilot[1].wait) {
      const [pid, ptd] = pilot;
      const done = await finishedBy(ptd, overviewOf, now);
      if (done) {
        const { why, rows, tickets } = done;
        const key = `pilot:${topic.id}:${hash(`${sessionKeyOf(pid, ptd)}|${urlsOf(rows).join(',')}|${tickets.map((tk) => tk.ref).sort().join(',')}`)}`;
        if (!settled(store, key)) {
          standing.add(key);
          if (!proposalFor(key)) {
            const plan = {
              topicId: topic.id,
              topic: topic.name,
              pilot: true,
              why,
              sessions: [sessionPlan(pid, ptd, overviewOf, elsewhere)],
            };
            await propose(key, plan, agent, projectId, agent.mode === 'auto' ? { reason: 'pilot' } : null);
          }
        }
      }
    }
  }

  // What is gone, busy again or no longer the case takes its proposal with it.
  for (const p of crewProposals()) if (!standing.has(p.requestId)) dropProposal(p.requestId);
}

async function propose(key, plan, agent, projectId, held) {
  // Made again (held for another reason): what the user unticked stays unticked.
  const excluded = (proposalFor(key)?.excluded || []).filter((id) => plan.sessions.some((s) => String(s.tabId) === id));
  setProposal({
    requestId: key,
    projectId,
    agentId: agent.id,
    template: agent.template,
    agentName: agent.name || null,
    kind: 'landed',
    status: 'ready',
    held,
    proposal: proposalOf(pickPlan(plan, excluded).plan),
    plan,
    ...(excluded.length ? { excluded } : {}),
    at: Date.now(),
  });
  if (!_counted.has(key)) {
    _counted.add(key);
    api()?.autopilot?.crewRecord?.({ projectId, agentId: agent.id, outcome: 'proposed', key, entry: journalEntry(proposalFor(key)) });
  }
}

/** Confirm on a crew proposal: do it, and count it as taken as proposed (with changes when sessions were unticked). */
async function confirm(requestId) {
  const p = proposalFor(requestId);
  if (!p || p.status !== 'ready' || !p.plan) return false;
  if (p.kind === A.STALL_KIND) {
    // The pilot moved since: nothing stalls any more, and the next pass drops it.
    if (!relay(p.plan)) return false;
    settle(requestId);
    dropProposal(requestId);
    api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: 'unchanged', key: requestId, entry: journalEntry(p) });
    reportRelayed(p.agentName || t(`autopilot.template.${p.template}.name`), p.plan);
    return true;
  }
  if (p.kind === 'pr') {
    // The session started working since: the proposal comes back once it rests.
    if (!sendPrompt(p.plan, p.agentName || t(`autopilot.template.${p.template || 'mechanic'}.name`))) return false;
    settle(requestId);
    dropProposal(requestId);
    api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: 'unchanged', key: requestId, entry: journalEntry(p) });
    reportSent(p.agentName || t(`autopilot.template.${p.template}.name`), p);
    return true;
  }
  // The sessions the user left ticked close; the unticked ones stay open, and
  // are not proposed again in this state.
  const { plan, keep } = pickPlan(p.plan, p.excluded);
  if (!plan.sessions.length) return false;
  const seenKeys = keep.map((s) => s.keepKey).filter(Boolean);
  settle(requestId);
  seenKeys.forEach(settle);
  dropProposal(requestId);
  const out = await land(plan);
  const taken = { ...p, proposal: proposalOf(plan), plan };
  api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: keep.length ? 'changed' : 'unchanged', key: requestId, seenKeys, entry: landedEntry(taken, out) });
  report(p.agentName || t(`autopilot.template.${p.template}.name`), plan, { ...out, left: keep.map((s) => s.name) });
  return true;
}

/**
 * Tick or untick one session of the Ground crew's list. An unticked session
 * stays open on Confirm; the proposal's words (its worktrees, its tickets)
 * follow what is ticked.
 */
function toggleSession(requestId, tabId) {
  const p = proposalFor(requestId);
  const id = String(tabId);
  if (!p || p.kind !== 'landed' || p.plan?.pilot || !p.plan?.sessions?.some((s) => String(s.tabId) === id)) return false;
  const set = new Set(p.excluded || []);
  if (set.has(id)) set.delete(id);
  else set.add(id);
  const excluded = [...set];
  setProposal({ ...p, excluded, proposal: proposalOf(pickPlan(p.plan, excluded).plan) });
  return true;
}

/** Dismiss: the topic stays as it is, and this state is not proposed again. */
function dismiss(requestId) {
  const p = proposalFor(requestId);
  if (!p) return false;
  settle(requestId);
  dropProposal(requestId);
  api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: 'rejected', key: requestId, entry: journalEntry(p) });
  return true;
}

/** Read what the crew needs, then look. One pass at a time. */
async function tick() {
  // One pass at a time; one asked for meanwhile runs once this one is done.
  if (_running) { _again = true; return; }
  _running = true;
  _again = false;
  try {
    const { store } = autopilotState.get();
    if (!store) return;
    const watched = (td) => (!!td?.topic && !!A.agentFor(store, projectIdOf(td), 'landed'))
      || (td?.mode === 'chat' && !!A.agentFor(store, projectIdOf(td), 'pr'));
    const terminals = terminalsState().get().terminals;
    if ([...terminals.values()].some(watched)) {
      await board().refreshOverviews(() => {}, { only: watched });
    }
    await evaluate();
  } catch (e) {
    console.error('[AutopilotCrew] pass failed:', e.message);
  } finally {
    _running = false;
    // What this pass did (a session closed) changed the tabs: look again.
    if (_again) { _again = false; soon(); }
  }
}

/** A pass soon: a tab went idle, an agent was switched on. */
function soon() {
  clearTimeout(_settle);
  _settle = setTimeout(tick, SETTLE_MS);
}

/**
 * Start watching, from boot. Idempotent.
 * @param {{ notify?: (type: string, title: string, body: string, terminalId: any) => boolean }} [deps]
 *   renderer.js's showNotification, for what the Mechanic only tells the user
 */
function start({ notify } = {}) {
  if (typeof notify === 'function') _notify = notify;
  if (_timer) return;
  _timer = setInterval(tick, TICK_MS);
  _unsubscribe = [
    terminalsState().subscribe(soon),
    // The packs changed (an agent on, AUTO): look again. Its own proposals do not count.
    autopilotState.subscribe(() => {
      const { store } = autopilotState.get();
      if (store !== _lastStore) { _lastStore = store; soon(); }
    }),
  ];
  soon();
}

function stop() {
  clearInterval(_timer);
  clearTimeout(_settle);
  _timer = null;
  _settle = null;
  _unsubscribe.forEach((u) => u?.());
  _unsubscribe = [];
}

function _reset() {
  stop();
  _running = false;
  _again = false;
  _lastStore = null;
  _counted.clear();
  _settled.clear();
  _notifying.clear();
  _baseChecks.clear();
  _mechanicWaiting.clear();
  _waitNoted.clear();
  _ticketStates.clear();
  _readyPrStates.clear();
  _readings.clear();
}

/** Tests: no wait between closing the sessions and cleaning their worktrees. */
function _setCloseSettle(ms) { closeSettleMs = ms; }

module.exports = {
  _setCloseSettle,
  start,
  stop,
  tick,
  evaluate,
  confirm,
  dismiss,
  toggleSession,
  land,
  proposalForTopic,
  stallForTopic,
  proposalForPr,
  proposalsForTab,
  finishedSession,
  refuseSend,
  mechanicWaits,
  prKey,
  mechanicPlan,
  _reset,
};
