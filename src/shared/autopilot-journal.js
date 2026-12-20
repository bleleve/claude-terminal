/**
 * The Autopilot's decision journal: what each agent looked at, proposed, did
 * and why, kept a month per project and read as one dossier per decision.
 *
 * It used to be a flat list of lines inside autopilot.json, capped at 400 for
 * every project together: a busy day kept two days of history instead of the
 * week it promised, one decision was three lines nothing tied together
 * (proposed, held, then accepted), the Mechanic wrote "waits" again on every
 * pass, and the agent's reason never reached it. Here:
 *
 *   - every event carries the id of the decision it belongs to (the prompt's
 *     request id for the Navigator, the state's key for the crew), so a
 *     dossier gathers its proposal, what held it, how it ended and who
 *     answered;
 *   - an event keeps the agent's reason, the rules it was given, what the user
 *     answered instead, and the plan or report it was about;
 *   - a "waits" that repeats the decision's last event is not written again;
 *   - retention is per project (JOURNAL_DAYS, and PROJECT_MAX events), so one
 *     project's activity never pushes out another's history.
 *
 * Tabs close; their names and topics are kept as `label` records, written
 * when the renderer sees a tab the journal speaks of, so a closed session is
 * still named and grouped under its topic.
 *
 * Shared verbatim by main (services/AutopilotJournal.js, the only writer) and
 * the renderer (state/autopilotJournal.state.js, the Cockpit and the session's
 * side panel). No I/O here.
 */

'use strict';

const A = require('./autopilot');

const JOURNAL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Events kept per project at most, whatever their age: a runaway loop cannot grow the file without end. */
const PROJECT_MAX = 6000;
const EVENTS = ['proposed', 'unchanged', 'changed', 'rejected', 'handled', 'held', 'abstained', 'failed', 'waiting', 'notified', 'expired', 'redirected', 'answered'];
/** What a dossier is at, from its last event (statusOf). */
const STATUSES = ['pending', 'waiting', 'accepted', 'corrected', 'rejected', 'auto', 'none', 'notified', 'expired', 'redirected', 'answered'];
/**
 * Beside the Autopilot's kinds, what a session asks the user that no agent
 * answers: a tool's permission prompt (the transcript keeps no trace of it,
 * so it is written here when the user answers), and an action only the user
 * can do (read from the transcript, shared/session-timeline.js).
 */
const PERMISSION_KIND = 'permission';
const KINDS = [...A.KINDS, PERMISSION_KIND, 'action'];
/** The user, as the author of a decision no agent took. */
const USER_AGENT = 'user';
const STATUS_OF_EVENT = {
  proposed: 'pending',
  held: 'pending',
  waiting: 'waiting',
  unchanged: 'accepted',
  changed: 'corrected',
  rejected: 'rejected',
  handled: 'auto',
  abstained: 'none',
  failed: 'none',
  notified: 'notified',
  expired: 'expired',
  // The user sent the session (or its pilot) a correction from the dossier.
  redirected: 'redirected',
  // The user answered a prompt no agent looked at (a tool's permission).
  answered: 'answered',
};
/** How many of each list an event's `effects` keep. */
const EFFECTS_MAX = 20;
/** Periods the filters offer, in days. */
const PERIODS = [1, 7, 30];

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** The fields of a proposal kept, enough to say it again and to explain it. */
function proposalOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const k of ['decision', 'topic', 'topicId', 'why', 'code', 'session', 'check', 'base', 'line']) {
    if (typeof raw[k] === 'string') out[k] = str(raw[k], 200);
  }
  for (const k of ['worktrees', 'kept']) if (Number.isFinite(raw[k])) out[k] = raw[k];
  if (typeof raw.feedback === 'string') out.feedback = str(raw.feedback, 2000);
  if (typeof raw.reason === 'string' && raw.reason.trim()) out.reason = str(raw.reason, 600);
  if (typeof raw.gate === 'string') out.gate = str(raw.gate, 40);
  if (Array.isArray(raw.sessions)) out.sessions = raw.sessions.slice(0, 12).map((s) => str(String(s), 120));
  if (Array.isArray(raw.missing)) out.missing = raw.missing.slice(0, 6).map((q) => str(String(q), 200));
  if (raw.answers && typeof raw.answers === 'object') {
    out.answers = Object.fromEntries(Object.entries(raw.answers).slice(0, 6).map(([q, a]) => [str(q, 200), str(String(a), 500)]));
  }
  if (raw.pr && typeof raw.pr === 'object') {
    out.pr = { number: Number.isFinite(raw.pr.number) ? raw.pr.number : null, title: str(raw.pr.title, 200), url: str(raw.pr.url, 400) };
  }
  return Object.keys(out).length ? out : null;
}

/** What the user answered instead of the proposal (userAnswerOf), as kept. */
function answerOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  if (raw.answers && typeof raw.answers === 'object') {
    out.answers = Object.fromEntries(Object.entries(raw.answers).slice(0, 6).map(([q, a]) => [str(q, 200), str(String(a), 500)]));
  }
  if (typeof raw.decision === 'string') out.decision = str(raw.decision, 40);
  if (typeof raw.feedback === 'string' && raw.feedback.trim()) out.feedback = str(raw.feedback, 2000);
  if (typeof raw.allowed === 'boolean') out.allowed = raw.allowed;
  return Object.keys(out).length ? out : null;
}

/** A tab as it was when it closed or opened: enough to reopen it in its topic. */
function tabRecordOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {};
  for (const [k, max] of [['tabId', 120], ['cliSessionId', 120], ['cwd', 1000], ['name', 120], ['topicId', 120], ['topicName', 120], ['topicRole', 20], ['ticketRef', 200], ['ticketConnectionId', 120], ['mode', 20], ['projectId', 120]]) {
    const v = str(raw[k], max);
    if (v) out[k] = v;
  }
  if (typeof raw.closed === 'boolean') out.closed = raw.closed;
  if (typeof raw.opened === 'boolean') out.opened = raw.opened;
  return out.tabId || out.cliSessionId ? out : null;
}

/**
 * What a decision changed outside the conversation, kept so it can be told
 * and, later, undone: tickets moved or created (with the state they left),
 * tabs closed or opened, worktrees and branches removed (with their commit),
 * Compose stacks taken down, processes stopped.
 */
function effectsOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const list = (v, fn) => (Array.isArray(v) ? v.slice(0, EFFECTS_MAX).map(fn).filter(Boolean) : []);
  const state = (v) => (v && typeof v === 'object' && (v.id || v.name)
    ? { id: str(v.id, 120) || null, name: str(v.name, 120) || null, category: str(v.category, 40) || null }
    : null);
  const out = {
    tickets: list(raw.tickets, (tk) => {
      const key = str(tk?.key, 120);
      if (!key) return null;
      const t = { key, connectionId: str(tk.connectionId, 120) || null, ref: str(tk.ref, 200) || null, title: str(tk.title, 200) || null };
      const from = state(tk.from);
      const to = state(tk.to);
      if (from) t.from = from;
      if (to) t.to = to;
      if (tk.created === true) t.created = true;
      return t;
    }),
    tabs: list(raw.tabs, tabRecordOf),
    worktrees: list(raw.worktrees, (wt) => {
      const dir = str(wt?.dir, 1000);
      if (!dir) return null;
      const w = { dir, branch: str(wt.branch, 250) || null, sha: str(wt.sha, 64) || null, projectPath: str(wt.projectPath, 1000) || null };
      if (typeof wt.removed === 'boolean') w.removed = wt.removed;
      if (typeof wt.created === 'boolean') w.created = wt.created;
      if (wt.remote === true) w.remote = true;
      return w;
    }),
    branches: list(raw.branches, (b) => {
      const name = str(b?.name, 250);
      return name ? { name, sha: str(b.sha, 64) || null, projectPath: str(b.projectPath, 1000) || null, deleted: b.deleted === true } : null;
    }),
    stacks: list(raw.stacks, (st) => {
      const project = str(typeof st === 'string' ? st : st?.project, 120);
      return project ? { project, dir: str(st?.dir, 1000) || null } : null;
    }),
  };
  if (Number.isFinite(raw.processes) && raw.processes > 0) out.processes = Math.floor(raw.processes);
  for (const k of ['tickets', 'tabs', 'worktrees', 'branches', 'stacks']) if (!out[k].length) delete out[k];
  return Object.keys(out).length ? out : null;
}

/** The questions of a prompt, with their options, as asked. */
function questionsOf(raw) {
  if (!Array.isArray(raw)) return null;
  const out = raw.slice(0, 4).map((q) => ({
    question: str(q?.question, 300),
    options: (Array.isArray(q?.options) ? q.options : []).slice(0, 6).map((o) => str(typeof o === 'string' ? o : o?.label, 120)).filter(Boolean),
  })).filter((q) => q.question);
  return out.length ? out : null;
}

/**
 * An event as stored, or null when it is not one. Unknown fields are dropped,
 * every string is capped.
 */
function normalizeEvent(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isFinite(raw.at) || !EVENTS.includes(raw.event)) return null;
  const projectId = str(raw.projectId, 120);
  const agentId = str(raw.agentId, 80);
  if (!projectId || !agentId) return null;
  const e = {
    at: raw.at,
    decisionId: str(raw.decisionId, 400) || null,
    projectId,
    agentId,
    template: raw.template && A.TEMPLATES[raw.template] ? raw.template : null,
    agentName: str(raw.agentName, 60) || null,
    kind: KINDS.includes(raw.kind) ? raw.kind : null,
    event: raw.event,
    proposal: proposalOf(raw.proposal),
    subject: str(raw.subject, 200) || null,
    tabId: str(raw.tabId, 120) || null,
  };
  if (raw.held && typeof raw.held === 'object' && typeof raw.held.reason === 'string') {
    e.held = { reason: str(raw.held.reason, 40) };
    if (typeof raw.held.gate === 'string') e.held.gate = str(raw.held.gate, 40);
    if (Number.isFinite(raw.held.cap)) e.held.cap = raw.held.cap;
  }
  // Who answered an outcome: the agent on the user's Confirm, or the user alone.
  if (raw.by === 'confirm' || raw.by === 'user') e.by = raw.by;
  const reason = str(raw.reason, 600);
  if (reason) e.reason = reason;
  const rule = str(raw.rule, 300);
  if (rule) e.rule = rule;
  if (Array.isArray(raw.rules)) {
    const rules = raw.rules.map((r) => str(typeof r === 'string' ? r : r?.text, 300)).filter(Boolean).slice(0, 6);
    if (rules.length) e.rules = rules;
  }
  const answer = answerOf(raw.answer);
  if (answer) e.answer = answer;
  const detail = str(raw.detail, 1200);
  if (detail) e.detail = detail;
  const questions = questionsOf(raw.questions);
  if (questions) e.questions = questions;
  const effects = effectsOf(raw.effects);
  if (effects) e.effects = effects;
  // A correction's addressee, as named when it went: the session or its pilot.
  const target = str(raw.target, 120);
  if (target) e.target = target;
  // The session that raised what the decision is about (a report to its pilot): its Timeline shows it too.
  const sourceTabId = str(raw.sourceTabId, 120);
  if (sourceTabId) e.sourceTabId = sourceTabId;
  // The tool call the decision answered, as the transcript names it (the session's Timeline).
  const toolUseId = str(raw.toolUseId, 120);
  if (toolUseId) e.toolUseId = toolUseId;
    // The correction itself: what the user asked instead.
  const note = str(raw.note, 2000);
  if (note) e.note = note;
  return e;
}

/** A tab's name and topic, as last seen: a closed session keeps them. */
function normalizeLabel(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isFinite(raw.at)) return null;
  const tabId = str(raw.tabId, 120);
  if (!tabId) return null;
  const label = { type: 'label', at: raw.at, tabId, name: str(raw.name, 120) || null };
  const topicId = str(raw.topicId, 120);
  const topicName = str(raw.topicName, 120);
  if (topicId && topicName) { label.topicId = topicId; label.topicName = topicName; }
  // What reopening the session takes, once its tab is closed.
  for (const [k, max] of [['projectId', 120], ['cliSessionId', 120], ['cwd', 1000], ['mode', 20], ['topicRole', 20]]) {
    const v = str(raw[k], max);
    if (v) label[k] = v;
  }
  return label;
}

const LABEL_FIELDS = ['name', 'topicId', 'topicName', 'projectId', 'cliSessionId', 'cwd', 'mode', 'topicRole'];

/** Whether a label says something new about its tab. */
function labelChanged(before, next) {
  if (!next) return false;
  if (!before) return !!(next.name || next.topicId || next.cliSessionId);
  return LABEL_FIELDS.some((k) => (before[k] || null) !== (next[k] || null));
}

/**
 * The id of the decision an event belongs to when its writer gave none (an
 * older line): the agent, the session, the kind and what it was about.
 */
function fallbackDecisionId(e) {
  const about = e.proposal?.pr?.url ? `${e.proposal.pr.url}#${e.proposal.code || ''}` : e.proposal?.topicId || e.subject || '';
  return `${e.agentId}|${e.kind || ''}|${e.tabId || ''}|${about}`;
}

/** Events that end a decision: the next one with the same fallback id opens another. */
const CLOSING = new Set(['unchanged', 'changed', 'rejected', 'handled', 'abstained', 'failed', 'notified', 'expired']);

/**
 * The journal lines of autopilot.json before this module, as events: each
 * gets a decision id, a run of lines about the same thing (proposed, then
 * accepted) sharing one until a line ends it.
 */
function fromLegacy(entries) {
  const open = new Map();
  let n = 0;
  const out = [];
  for (const raw of Array.isArray(entries) ? entries : []) {
    const e = normalizeEvent(raw);
    if (!e) continue;
    const base = fallbackDecisionId(e);
    let id = open.get(base);
    if (!id) { id = `legacy:${(n++).toString(36)}:${base}`.slice(0, 400); open.set(base, id); }
    e.decisionId = id;
    if (CLOSING.has(e.event)) open.delete(base);
    out.push(e);
  }
  return out;
}

/**
 * Whether an event repeats what its decision already says: the Mechanic
 * still waiting, a proposal held again for the same reason.
 */
function isRepeat(last, e) {
  if (!last || last.event !== e.event) return false;
  if (e.event === 'waiting') return true;
  if (e.event === 'held') return (last.held?.reason || null) === (e.held?.reason || null);
  return false;
}

/**
 * Drop what a project no longer keeps: older than JOURNAL_DAYS, or beyond its
 * PROJECT_MAX newest. Each project counts on its own.
 * @param {Array} events oldest first
 * @returns {Array} the events kept, oldest first
 */
function retain(events, now = Date.now(), { days = JOURNAL_DAYS, perProject = PROJECT_MAX } = {}) {
  const since = now - days * DAY_MS;
  const fresh = (events || []).filter((e) => e && e.at >= since);
  const count = new Map();
  const keep = new Array(fresh.length);
  for (let i = fresh.length - 1; i >= 0; i--) {
    const n = (count.get(fresh[i].projectId) || 0) + 1;
    count.set(fresh[i].projectId, n);
    keep[i] = n <= perProject;
  }
  return fresh.filter((_, i) => keep[i]);
}

/** What a dossier is at, from its last event. */
function statusOf(last) {
  return (last && STATUS_OF_EVENT[last.event]) || 'pending';
}

/**
 * The journal as dossiers, newest first: one per decision, its events oldest
 * first, and what the reader needs at the top (status, who answered, the
 * agent's reason, the user's answer, the session and its topic).
 * @param {Array} events oldest first
 * @param {Object<string, Object>} [labels] tabId -> label
 */
function decisionsOf(events, labels = {}) {
  const byId = new Map();
  for (const e of events || []) {
    if (!e) continue;
    const id = e.decisionId || fallbackDecisionId(e);
    let d = byId.get(id);
    if (!d) {
      d = { id, projectId: e.projectId, agentId: e.agentId, template: e.template, agentName: e.agentName, kind: e.kind, tabId: e.tabId, subject: e.subject, startedAt: e.at, at: e.at, events: [] };
      byId.set(id, d);
    }
    d.events.push(e);
    d.at = Math.max(d.at, e.at);
    for (const k of ['tabId', 'subject', 'kind', 'template', 'agentName']) if (!d[k] && e[k]) d[k] = e[k];
  }
  const out = [];
  for (const d of byId.values()) {
    const last = d.events[d.events.length - 1];
    d.status = statusOf(last);
    d.last = last;
    if (last.by) d.by = last.by;
    if (last.held) d.held = last.held;
    for (const e of d.events) {
      if (e.proposal) d.proposal = e.proposal;
      if (e.reason) d.reason = e.reason;
      if (e.rule) d.rule = e.rule;
      if (e.rules) d.rules = e.rules;
      if (e.answer && e.event !== 'redirected') d.answer = e.answer;
      if (e.detail) d.detail = e.detail;
      if (e.questions) d.questions = e.questions;
      if (e.effects) d.effects = e.effects;
      if (e.toolUseId) d.toolUseId = e.toolUseId;
      if (e.sourceTabId) d.sourceTabId = e.sourceTabId;
      if (e.event === 'redirected') d.redirects = [...(d.redirects || []), { at: e.at, text: e.note || '', target: e.target || null }];
    }
    if (!d.reason && d.proposal?.reason) d.reason = d.proposal.reason;
    const label = d.tabId ? labels[d.tabId] : null;
    d.session = label?.name || d.proposal?.session || null;
    if (label?.topicId) d.topic = { id: label.topicId, name: label.topicName };
    else if (d.proposal?.topicId && d.proposal?.topic) d.topic = { id: d.proposal.topicId, name: d.proposal.topic };
    else d.topic = null;
    out.push(d);
  }
  return out.sort((a, b) => b.at - a.at);
}

/**
 * The words a dossier is found by: what it was about, what was proposed and
 * answered, why, its session, topic and pull request.
 */
function searchText(d) {
  const parts = [d.subject, d.session, d.topic?.name, d.reason, d.rule, d.detail, d.agentName];
  const p = d.proposal || {};
  parts.push(p.feedback, p.topic, p.session, p.line, p.check, p.base, p.pr?.title, p.pr?.url, p.pr?.number != null ? `#${p.pr.number}` : '');
  for (const [q, a] of Object.entries(p.answers || {})) parts.push(q, a);
  for (const [q, a] of Object.entries(d.answer?.answers || {})) parts.push(q, a);
  parts.push(d.answer?.feedback);
  for (const r of d.redirects || []) parts.push(r.text, r.target);
  for (const tk of d.effects?.tickets || []) parts.push(tk.key, tk.title);
  for (const b of d.effects?.branches || []) parts.push(b.name);
  for (const q of d.questions || []) parts.push(q.question, ...(q.options || []).map((o) => (typeof o === 'string' ? o : o?.label)));
  // A Timeline item read from the transcript: the plan, the action asked, what was answered.
  const item = d.item || {};
  parts.push(item.plan, item.title, item.instructions, item.note, ...Object.values(item.answers || {}));
  for (const s of p.sessions || []) parts.push(s);
  return parts.filter(Boolean).join('\n').toLowerCase();
}

/** Lowercased, accents off: "réponse" finds "reponse" and the other way. */
function fold(s) {
  return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/**
 * The dossiers a set of filters keeps. Each list filter is "any of": empty
 * keeps everything. `query` is every word, anywhere in the dossier.
 * @param {Array} decisions
 * @param {{ projectIds?: string[], agents?: string[], statuses?: string[], kinds?: string[],
 *   days?: number|null, tabIds?: string[], topicIds?: string[], query?: string, now?: number }} f
 */
function filterDecisions(decisions, f = {}) {
  const now = f.now || Date.now();
  const since = Number.isFinite(f.days) && f.days > 0 ? now - f.days * DAY_MS : null;
  const has = (list, v) => !Array.isArray(list) || !list.length || list.includes(v);
  const words = fold(f.query).split(/\s+/).filter(Boolean);
  return (decisions || []).filter((d) => {
    if (since != null && d.at < since) return false;
    if (!has(f.projectIds, d.projectId)) return false;
    if (!has(f.agents, d.template || d.agentId)) return false;
    if (!has(f.statuses, d.status)) return false;
    if (!has(f.kinds, d.kind)) return false;
    if (Array.isArray(f.tabIds) && f.tabIds.length && !f.tabIds.includes(d.tabId) && !(d.sourceTabId && f.tabIds.includes(d.sourceTabId))) return false;
    if (!has(f.topicIds, d.topic?.id || null)) return false;
    if (words.length) {
      const text = fold(searchText(d));
      if (!words.every((w) => text.includes(w))) return false;
    }
    return true;
  });
}

/** How many dossiers each value of a facet would keep, the other filters applied. */
function facetCounts(decisions, f, facet, valueOf) {
  const rest = { ...f, [facet]: [] };
  const counts = new Map();
  for (const d of filterDecisions(decisions, rest)) {
    const v = valueOf(d);
    if (v == null) continue;
    counts.set(v, (counts.get(v) || 0) + 1);
  }
  return counts;
}

/**
 * What the user answered instead of the proposal, from the permission result
 * (or a report's decision): what the dossier shows beside the proposal.
 */
function userAnswerOf(kind, result) {
  if (!result || typeof result !== 'object') return null;
  if (kind === A.REPORT_KIND) return typeof result.decision === 'string' ? { decision: result.decision } : null;
  if (kind === 'question') {
    const answers = result.updatedInput?.answers;
    return answers && typeof answers === 'object' ? { answers } : null;
  }
  if (kind === 'plan') {
    const allowed = result.behavior === 'allow';
    return allowed ? { allowed: true } : { allowed: false, feedback: typeof result.message === 'string' ? result.message : '' };
  }
  return null;
}

/** What a prompt was about beyond its first line: the plan, or the report, cut short. */
function detailOf(kind, input) {
  if (kind === 'plan') return str(String(input?.plan || ''), 1200) || null;
  if (kind === A.REPORT_KIND) {
    const r = input?.report || {};
    return str([r.title, r.details].filter((s) => typeof s === 'string' && s.trim()).join('\n\n'), 1200) || null;
  }
  return null;
}

/** One JSONL line for an event or a label. */
function toLine(record) {
  return JSON.stringify(record);
}

/**
 * The journal file's lines, read. A line that does not parse is counted, not
 * fatal: the file is append-only, so a crash mid-write costs that line alone.
 * @returns {{ events: Array, labels: Object<string, Object>, bad: number }}
 */
function parseLines(text) {
  const events = [];
  const labels = {};
  let bad = 0;
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let raw;
    try { raw = JSON.parse(line); } catch { bad++; continue; }
    if (raw?.type === 'label') {
      const label = normalizeLabel(raw);
      if (label) labels[label.tabId] = label;
      else bad++;
      continue;
    }
    const e = normalizeEvent(raw);
    if (e) events.push(e);
    else bad++;
  }
  events.sort((a, b) => a.at - b.at);
  return { events, labels, bad };
}

module.exports = {
  JOURNAL_DAYS,
  PROJECT_MAX,
  KINDS,
  PERMISSION_KIND,
  USER_AGENT,
  EVENTS,
  STATUSES,
  PERIODS,
  normalizeEvent,
  normalizeLabel,
  effectsOf,
  tabRecordOf,
  labelChanged,
  fromLegacy,
  isRepeat,
  retain,
  statusOf,
  decisionsOf,
  filterDecisions,
  facetCounts,
  searchText,
  userAnswerOf,
  detailOf,
  questionsOf,
  toLine,
  parseLines,
  fallbackDecisionId,
};
