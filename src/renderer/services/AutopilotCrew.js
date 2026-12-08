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
 * A topic lands when every pull request its sessions opened is merged and
 * none of its sessions works or waits. The Ground crew then proposes, in one
 * line, what is left to do by hand today:
 *
 *   - move the tickets its sessions are linked to into a Done state;
 *   - close the topic, which closes its sessions;
 *   - remove the worktrees whose branch was merged, never forced: one with
 *     changes or commits not pushed, or that a tab outside the topic still
 *     uses, is kept and the result says so.
 *
 * In ASK it waits on the topic's card on the board, Confirm or Dismiss; in
 * AUTO it lands the topic itself, within the hourly cap, and says what it did.
 * Not over a result the user has not read yet: closing the session would take
 * it out of sight, so then it proposes, and says why it waits.
 * It is a rule of the app's, not a model: nothing to instruct, nothing to
 * teach.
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
 */

'use strict';

const A = require('../../shared/autopilot');
const { t } = require('../i18n');
const { autopilotState, proposalFor } = require('../state/autopilot.state');
const { buildCards, sessionPrRows } = require('./dashboard/moves');

const TICK_MS = 60 * 1000;
const SETTLE_MS = 3000;
const HOUR_MS = 60 * 60 * 1000;
const FINISHED = ['done', 'canceled'];
/** What the Mechanic answers, in the order the Git tab ranks them. */
const MECHANIC_CODES = ['conflicts', 'ciFailed', 'changesRequested', 'behind'];
/** How long a base's checks are trusted before they are read again. */
const BASE_TTL_MS = 5 * 60 * 1000;

const api = () => window.electron_api;
const terminalsState = () => require('../state/terminals.state').terminalsState;
const board = () => require('../ui/components/MoveBoard');

let _timer = null;
let _settle = null;
let _running = false;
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
/** `${repo}@${base}` -> { at, failing: Set<string>|null }: the base's red checks. */
const _baseChecks = new Map();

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

const isBusy = (td) => td.status === 'working' || td.status === 'loading' || !!td.pendingPermission;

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

/**
 * What a landing settles: the topic and the pull requests merged. A topic that
 * lands again later, with another one, is a new state.
 */
function landingKey(card, terminals, overviewOf) {
  const urls = [];
  for (const id of card.tabIds) {
    const ov = overviewOf(terminals.get(id));
    if (ov?.mode !== 'session') continue;
    for (const ws of ov.workspaces || []) if (ws.pr?.pullRequest?.url) urls.push(ws.pr.pullRequest.url);
    for (const e of ov.createdPrs || []) if (e.pullRequest?.url) urls.push(e.pullRequest.url);
  }
  return `landed:${card.topic.id}:${hash([...new Set(urls)].sort().join('|'))}`;
}

/**
 * What landing a topic takes, from its sessions' overviews and ticket links.
 * Async only for the tickets: which are linked, and which are not done yet.
 */
async function landingPlan(card, terminals, overviewOf) {
  const tds = card.tabIds.map((id) => terminals.get(id)).filter(Boolean);
  const inTopic = new Set(card.tabIds.map(String));
  const elsewhere = [...terminals.entries()].filter(([id]) => !inTopic.has(String(id))).map(([, td]) => td);
  const worktrees = [];
  const kept = [];
  const dirs = new Set();
  for (const td of tds) {
    const ov = overviewOf(td);
    if (ov?.mode !== 'session') continue;
    for (const ws of ov.workspaces || []) {
      if (ws.isRoot || ws.removed || !ws.dir || dirs.has(ws.dir)) continue;
      dirs.add(ws.dir);
      // Only a worktree whose branch landed: anything else is still work.
      if (ws.pr?.pullRequest?.state !== 'merged') continue;
      const d = ws.dirty || {};
      const changes = (d.staged || 0) + (d.unstaged || 0) + (d.untracked || 0) + (d.conflicts || 0);
      if (changes || ws.ahead > 0) kept.push({ dir: ws.dir, reason: 'changes' });
      else if (elsewhere.some((o) => inside(o.cwd, ws.dir))) kept.push({ dir: ws.dir, reason: 'inUse' });
      else worktrees.push({ dir: ws.dir, branch: ws.branch || null, projectPath: projectPathOf(td) });
    }
  }

  const tickets = [];
  const links = api()?.issueLinks;
  const trackers = api()?.issueTrackers;
  for (const td of tds) {
    if (!td.claudeSessionId || !links?.get) continue;
    let res = null;
    try { res = await links.get(td.claudeSessionId); } catch (e) { /* no tickets read */ }
    for (const l of res?.ok ? res.links : []) {
      if (l.status !== 'linked' || tickets.some((x) => x.ref === l.ref)) continue;
      const key = l.ref.slice(l.ref.indexOf(':') + 1);
      // Already done or canceled: nothing to move. Unreadable: try at landing.
      let category = null;
      try {
        const got = await trackers?.getIssue?.(l.connectionId, key);
        category = got?.ok ? got.issue?.state?.category || null : null;
      } catch (e) { /* unknown */ }
      if (!FINISHED.includes(category)) tickets.push({ ref: l.ref, key, connectionId: l.connectionId });
    }
  }

  return {
    topicId: card.topic.id,
    topic: card.title,
    sessions: card.tabIds.length,
    worktrees,
    kept,
    tickets,
  };
}

/** The proposal's own words: what the suggestion line and the day's log show. */
function proposalOf(plan) {
  return {
    decision: 'land',
    topic: plan.topic,
    sessions: plan.sessions,
    worktrees: plan.worktrees.length,
    kept: plan.kept.length,
    tickets: plan.tickets.map((tk) => tk.key),
  };
}

// ── Landing ──────────────────────────────────────────────────────────────────

/** Move a ticket to the first Done state its tracker offers it. */
async function moveToDone({ connectionId, key }) {
  const trackers = api()?.issueTrackers;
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
  return true;
}

/**
 * Land a topic: tickets first (nothing local), then the sessions, then the
 * worktrees they ran in, never forced.
 * @returns {Promise<{ tickets: string[], ticketErrors: string[], closed: number, removed: string[], kept: Array }>}
 */
async function land(plan) {
  const out = { tickets: [], ticketErrors: [], closed: 0, removed: [], kept: [...plan.kept] };
  for (const tk of plan.tickets) {
    try {
      if (await moveToDone(tk)) out.tickets.push(tk.key);
    } catch (e) {
      out.ticketErrors.push(tk.key);
    }
  }
  try {
    out.closed = require('../ui/components/TerminalManager').closeTopic(plan.topicId) || 0;
  } catch (e) {
    console.error('[AutopilotCrew] closing the topic failed:', e.message);
  }
  for (const wt of plan.worktrees) {
    let res;
    try {
      res = await api().git.worktreeRemove({ projectPath: wt.projectPath, worktreePath: wt.dir, force: false });
    } catch (e) {
      res = { success: false, error: e.message };
    }
    if (res?.success) out.removed.push(wt.dir);
    else out.kept.push({ dir: wt.dir, reason: 'refused', error: res?.error || null });
  }
  return out;
}

/** What a landing did, in one toast. */
function report(label, plan, out) {
  const done = [];
  if (out.closed) done.push(t('autopilot.land.closed', { count: out.closed }));
  if (out.removed.length) done.push(t('autopilot.land.removed', { count: out.removed.length }));
  if (out.tickets.length) done.push(t('autopilot.land.moved', { keys: out.tickets.join(', ') }));
  const issues = [];
  if (out.kept.length) issues.push(t('autopilot.land.keptDirs', { dirs: out.kept.map((k) => k.dir.split(/[\\/]/).pop()).join(', ') }));
  if (out.ticketErrors.length) issues.push(t('autopilot.land.ticketErrors', { keys: out.ticketErrors.join(', ') }));
  try {
    require('../ui/components/Toast').showToast({
      type: issues.length ? 'warning' : 'success',
      title: t('autopilot.land.landed', { agent: label, topic: plan.topic }),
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
  const failing = pr.checks?.failing || [];
  const onBase = await failingOnBase(pr);
  const own = onBase ? failing.filter((c) => !onBase.has(c.name)) : failing;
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
function sendPrompt(plan) {
  const terminals = terminalsState().get().terminals;
  const entry = [...terminals.entries()].find(([id]) => String(id) === String(plan.tabId));
  const td = entry?.[1];
  if (!td || isBusy(td)) return false;
  if (td.tabId) {
    const res = require('../ui/components/TerminalManager').sendToTab(td.tabId, plan.prompt, { background: true });
    return res?.ok === true;
  }
  if (typeof td.chatView?.sendMessage !== 'function') return false;
  td.chatView.sendMessage(plan.prompt, [], [], { background: true });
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

/** One pass of the Mechanic over the resting chat sessions. */
async function evaluateMechanic(store, terminals, overviewOf, standing, now) {
  for (const [tabId, td] of terminals) {
    if (td?.mode !== 'chat' || !td.claudeSessionId) continue;
    const projectId = projectIdOf(td);
    const agent = A.agentFor(store, projectId, 'pr');
    // A session at work is on it already; it is looked at again once it rests.
    if (!agent || isBusy(td)) continue;
    let sent = false;
    for (const row of mechanicRows(td, overviewOf)) {
      const key = prKey(row.pr, row.verdict.code);
      if (settled(store, key)) continue;
      standing.add(key);
      let p = proposalFor(key);
      // Main's red may have cleared: an inherited failure is looked at again.
      if (!p || (p.status === 'inherited' && now - p.at > BASE_TTL_MS)) {
        p = mechanicProposal(key, row, tabId, td, agent, projectId, await mechanicPlan(row));
        setProposal(p);
        if (p.status === 'ready' && !_counted.has(key)) {
          _counted.add(key);
          api()?.autopilot?.crewRecord?.({ projectId, agentId: agent.id, outcome: 'proposed', key });
        }
      }
      // One prompt at a time: the session works on it, the next waits for it to rest.
      if (p.status !== 'ready' || agent.mode !== 'auto' || sent) continue;
      if (A.handledSince(store.log, agent.id, now - HOUR_MS) >= A.AUTO_CAP_PER_HOUR) {
        if (p.held?.reason !== 'cap') setProposal({ ...p, held: { reason: 'cap', cap: A.AUTO_CAP_PER_HOUR } });
        continue;
      }
      if (!sendPrompt(p.plan)) continue;
      sent = true;
      settle(key);
      dropProposal(key);
      standing.delete(key);
      api()?.autopilot?.crewHandled?.({ projectId, agentId: agent.id, kind: 'pr', proposal: { decision: 'send', code: p.proposal.code, session: p.proposal.session, check: p.proposal.check, base: p.proposal.base, pr: p.proposal.pr }, key });
      reportSent(labelOf(agent), p);
    }
  }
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

// ── Proposals ────────────────────────────────────────────────────────────────

function crewProposals() {
  return Object.values(autopilotState.get().proposals || {}).filter((p) => A.CREW_KINDS.includes(p.kind));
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

  for (const card of buildCards(terminals, overviewOf)) {
    if (!card.topic || !card.allMerged) continue;
    const tds = card.tabIds.map((id) => terminals.get(id)).filter(Boolean);
    const projectId = projectIdOf(tds[0]);
    const agent = A.agentFor(store, projectId, 'landed');
    // Nobody to land it, or something still runs: nothing to do yet.
    if (!agent || tds.some(isBusy)) continue;
    const key = landingKey(card, terminals, overviewOf);
    if (settled(store, key)) continue;
    standing.add(key);
    const existing = proposalFor(key);

    if (agent.mode === 'auto') {
      const unread = tds.filter((td) => td.unseenResultAt).length;
      const held = unread ? { reason: 'unread', count: unread }
        : A.handledSince(store.log, agent.id, now - HOUR_MS) >= A.AUTO_CAP_PER_HOUR ? { reason: 'cap', cap: A.AUTO_CAP_PER_HOUR }
          : null;
      if (held) {
        if (existing?.held?.reason !== held.reason) await propose(key, card, agent, projectId, terminals, overviewOf, held);
        continue;
      }
      const plan = existing?.plan || await landingPlan(card, terminals, overviewOf);
      settle(key);
      dropProposal(key);
      standing.delete(key);
      const out = await land(plan);
      api()?.autopilot?.crewHandled?.({ projectId, agentId: agent.id, kind: 'landed', proposal: proposalOf(plan), key });
      report(labelOf(agent), plan, out);
      continue;
    }
    if (!existing) await propose(key, card, agent, projectId, terminals, overviewOf, null);
  }

  // What is gone, busy again or no longer the case takes its proposal with it.
  for (const p of crewProposals()) if (!standing.has(p.requestId)) dropProposal(p.requestId);
}

async function propose(key, card, agent, projectId, terminals, overviewOf, held) {
  const plan = await landingPlan(card, terminals, overviewOf);
  setProposal({
    requestId: key,
    projectId,
    agentId: agent.id,
    template: agent.template,
    agentName: agent.name || null,
    kind: 'landed',
    status: 'ready',
    held,
    proposal: { ...proposalOf(plan), topicId: plan.topicId },
    plan,
    at: Date.now(),
  });
  if (!_counted.has(key)) {
    _counted.add(key);
    api()?.autopilot?.crewRecord?.({ projectId, agentId: agent.id, outcome: 'proposed', key });
  }
}

/** Confirm on a crew proposal: do it, and count it as taken as proposed. */
async function confirm(requestId) {
  const p = proposalFor(requestId);
  if (!p || p.status !== 'ready' || !p.plan) return false;
  if (p.kind === 'pr') {
    // The session started working since: the proposal comes back once it rests.
    if (!sendPrompt(p.plan)) return false;
    settle(requestId);
    dropProposal(requestId);
    api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: 'unchanged', key: requestId });
    reportSent(p.agentName || t(`autopilot.template.${p.template}.name`), p);
    return true;
  }
  settle(requestId);
  dropProposal(requestId);
  const out = await land(p.plan);
  api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: 'unchanged', key: requestId });
  report(p.agentName || t(`autopilot.template.${p.template}.name`), p.plan, out);
  return true;
}

/** Dismiss: the topic stays as it is, and this state is not proposed again. */
function dismiss(requestId) {
  const p = proposalFor(requestId);
  if (!p) return false;
  settle(requestId);
  dropProposal(requestId);
  api()?.autopilot?.crewRecord?.({ projectId: p.projectId, agentId: p.agentId, outcome: 'rejected', key: requestId });
  return true;
}

/** Read what the crew needs, then look. One pass at a time. */
async function tick() {
  if (_running) return;
  _running = true;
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
  }
}

/** A pass soon: a tab went idle, an agent was switched on. */
function soon() {
  clearTimeout(_settle);
  _settle = setTimeout(tick, SETTLE_MS);
}

/** Start watching, from boot. Idempotent. */
function start() {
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
  _lastStore = null;
  _counted.clear();
  _settled.clear();
  _baseChecks.clear();
}

module.exports = {
  start,
  stop,
  tick,
  evaluate,
  confirm,
  dismiss,
  landingPlan,
  landingKey,
  land,
  proposalForTopic,
  proposalForPr,
  prKey,
  mechanicPlan,
  _reset,
};
