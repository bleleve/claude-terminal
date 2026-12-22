/**
 * A session's Timeline: every moment the session needed a decision, and who
 * took it. Two sources, joined here:
 *
 *   - the transcript, read by main one line at a time (createCollector): each
 *     question the session asked with all its options and what was picked
 *     (several, for a multiple choice), each plan and whether it went
 *     through, each action it asked of the user and how that ended. That is
 *     the whole record, whoever answered;
 *   - the Autopilot's journal (shared/autopilot-journal.js): which agent
 *     answered, alone or on the user's Confirm, what it proposed and why, and
 *     what the agents did to the session on their own (the Mechanic's fixes,
 *     the Ground crew's landing).
 *
 * A transcript item and a dossier are the same decision when the dossier
 * carries the item's tool_use id (ChatService hands it to the Autopilot).
 * Older dossiers have none: they are matched on the question and the time.
 *
 * The result has the shape of a journal dossier, so the journal's list draws
 * it (ui/components/AutopilotJournal.js), with `decider` saying who decided.
 */

'use strict';

const J = require('./autopilot-journal');

const QUESTION_TOOL = 'AskUserQuestion';
const PLAN_TOOL = 'ExitPlanMode';
const USER_ACTION = /^mcp__.+__request_user_action$/;
/** The user, as the "agent" of a decision nobody else took. */
const USER_AGENT = J.USER_AGENT;
/** Who decided: the user, an agent alone, an agent on the user's Confirm; or nobody yet. */
const DECIDERS = ['you', 'auto', 'confirm', 'pending'];
const MATCH_WINDOW_MS = 10 * 60 * 1000;
const ITEMS_MAX = 500;
const PLAN_MAX = 6000;
/** The opening prompt of a session that continues another one (chat/contextHandoff.js buildHandoffSeed). */
const HANDOFF_MARK = '<context-handoff previous-session=';
const HANDOFF_SEED = /<context-handoff previous-session="([A-Za-z0-9_-]+)" tokens="\d+"(?: reason="[a-z]+")?>\n/;

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function lineTime(obj) {
  const at = typeof obj?.timestamp === 'string' ? Date.parse(obj.timestamp) : NaN;
  return Number.isFinite(at) ? at : 0;
}

function resultText(block) {
  const c = block?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n');
  return '';
}

/** How a `request_user_action` ended, from its tool_result (shared/user-action.js reads the same). */
function actionOutcome(text) {
  return require('./user-action').readUserActionResult(text);
}

/**
 * The transcript reader: fed one line at a time, it keeps the decision
 * points only. A line is parsed only when it may hold one: a tool_use of a
 * tool that asks the user, or the result of one already seen.
 *
 * `previous()` is the session this one continues, when it opened on a handoff
 * summary (an account switch, a full context, a long idle): the decisions
 * made before that are in the other transcript.
 */
function createCollector() {
  const items = new Map();
  const waiting = new Set();
  let previous = null;
  let opening = true;
  function readSeed(line) {
    // Only the opening prompt: the same tag further down is a quote of one.
    if (line.includes('"type":"assistant"')) { opening = false; return; }
    if (!line.includes(HANDOFF_MARK)) return;
    let obj;
    try { obj = JSON.parse(line); } catch { return; }
    if (obj?.type !== 'user') return;
    const seed = resultText(obj.message).match(HANDOFF_SEED);
    if (seed) { previous = seed[1]; opening = false; }
  }
  function onLine(line) {
    if (typeof line !== 'string' || !line) return;
    if (opening) readSeed(line);
    const asks = line.includes(QUESTION_TOOL) || line.includes(PLAN_TOOL) || line.includes('request_user_action');
    let answers = false;
    if (!asks && waiting.size && line.includes('tool_result')) {
      for (const id of waiting) { if (line.includes(id)) { answers = true; break; } }
    }
    if (!asks && !answers) return;
    let obj;
    try { obj = JSON.parse(line); } catch { return; }
    // The CLI also logs undated copies of messages (`api-request-blob`): one
    // read as the message itself would replace a decision with a blank, 1970 one.
    if (obj?.type !== 'assistant' && obj?.type !== 'user') return;
    const content = obj.message?.content;
    if (!Array.isArray(content)) return;
    const at = lineTime(obj);
    for (const block of content) {
      if (block?.type === 'tool_use' && block.id) {
        const item = itemOf(block, at, obj.uuid);
        if (item && items.size < ITEMS_MAX) {
          items.set(block.id, item);
          waiting.add(block.id);
        }
      } else if (block?.type === 'tool_result' && waiting.has(block.tool_use_id)) {
        const item = items.get(block.tool_use_id);
        waiting.delete(block.tool_use_id);
        settle(item, block, obj, at);
      }
    }
  }
  return { onLine, result: () => [...items.values()].sort((a, b) => a.at - b.at), previous: () => previous };
}

/** A decision point from its tool_use, or null for any other tool. */
function itemOf(block, at, uuid) {
  const input = block.input || {};
  const base = { toolUseId: block.id, at, ...(uuid ? { uuid: str(uuid, 80) } : {}) };
  if (block.name === QUESTION_TOOL) {
    const questions = (Array.isArray(input.questions) ? input.questions : []).slice(0, 6).map((q) => ({
      question: str(q?.question, 400),
      header: str(q?.header, 60) || null,
      multiSelect: q?.multiSelect === true,
      options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map((o) => ({ label: str(o?.label, 160), description: str(o?.description, 300) })).filter((o) => o.label),
    })).filter((q) => q.question);
    return questions.length ? { ...base, kind: 'question', questions } : null;
  }
  if (block.name === PLAN_TOOL) return { ...base, kind: 'plan', plan: str(String(input.plan || ''), PLAN_MAX) };
  if (USER_ACTION.test(block.name || '')) {
    return { ...base, kind: 'action', title: str(input.title, 300), instructions: str(input.instructions, 4000) };
  }
  return null;
}

/** What became of a decision point, from its tool_result. */
function settle(item, block, obj, at) {
  if (!item) return;
  item.answeredAt = at || item.at;
  const text = resultText(block);
  if (obj.interruptedByShutdown === true) { item.outcome = 'interrupted'; return; }
  if (item.kind === 'question') {
    const answers = obj.toolUseResult?.answers;
    if (answers && typeof answers === 'object' && !Array.isArray(answers)) {
      item.answers = Object.fromEntries(Object.entries(answers).slice(0, 6).map(([q, a]) => [str(q, 400), str(Array.isArray(a) ? a.join(', ') : String(a ?? ''), 1000)]));
      item.outcome = 'answered';
    } else {
      item.outcome = block.is_error ? 'refused' : 'answered';
      if (block.is_error) item.note = str(text, 1000);
    }
    return;
  }
  if (item.kind === 'plan') {
    item.outcome = block.is_error ? 'revised' : 'approved';
    if (block.is_error) item.note = str(text, 2000);
    return;
  }
  const read = actionOutcome(text);
  item.outcome = read.outcome;
  if (read.note) item.note = str(read.note, 1000);
}

/** The options a question's answer picked; for a multiple choice, each label in it. */
function pickedOptions(question, answer) {
  const text = String(answer ?? '').trim();
  if (!text) return { picked: [], other: '' };
  const labels = (question?.options || []).map((o) => (typeof o === 'string' ? o : o.label));
  if (labels.includes(text)) return { picked: [text], other: '' };
  if (!question?.multiSelect) return { picked: [], other: text };
  const parts = text.split(', ').map((s) => s.trim()).filter(Boolean);
  const picked = labels.filter((l) => parts.includes(l));
  // What is left once the labels are taken out: a free answer beside them.
  let rest = text;
  for (const l of picked) rest = rest.replace(l, '');
  rest = rest.split(',').map((s) => s.trim()).filter(Boolean).join(', ');
  return { picked, other: rest };
}

/**
 * Who decided a dossier: the agent alone, the agent on the user's Confirm,
 * the user (whatever the agent proposed), or nobody yet.
 */
function deciderOf(d) {
  const events = d.events || [];
  if (events.some((e) => e.event === 'handled')) return 'auto';
  if (events.some((e) => e.event === 'answered')) return 'you';
  const outcome = [...events].reverse().find((e) => ['unchanged', 'changed', 'rejected'].includes(e.event));
  if (outcome?.by === 'confirm') return 'confirm';
  if (d.item?.outcome && d.item.outcome !== 'interrupted') return 'you';
  if (outcome) return 'you';
  if (d.status === 'pending') return 'pending';
  return null;
}

/** A transcript item as a dossier of the user's own. */
function dossierOfItem(item, tab) {
  return {
    id: `item:${item.toolUseId}`,
    projectId: tab?.projectId || '',
    agentId: USER_AGENT,
    template: null,
    agentName: null,
    kind: item.kind,
    tabId: tab?.tabId || null,
    subject: item.kind === 'question' ? item.questions[0]?.question : item.kind === 'plan' ? planTitle(item.plan) : item.title,
    startedAt: item.at,
    at: item.answeredAt || item.at,
    events: [],
    status: item.outcome ? 'answered' : 'pending',
    topic: tab?.topic || null,
    session: tab?.name || null,
  };
}

function planTitle(plan) {
  return String(plan || '').split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) || '';
}

/**
 * The Timeline: the transcript's items, each joined to the dossier that
 * decided it if any, and the dossiers about this session that no item
 * stands for (what the agents did to it on their own). Newest first.
 * @param {Array} items createCollector's result
 * @param {Array} decisions the journal's dossiers for this session
 * @param {{ tabId?: string, projectId?: string, name?: string, topic?: Object }} [tab]
 */
function timelineOf(items, decisions, tab = null) {
  const byTool = new Map();
  const loose = [];
  for (const d of decisions || []) {
    if (d.toolUseId) byTool.set(d.toolUseId, d);
    else loose.push(d);
  }
  const used = new Set();
  const out = [];
  for (const item of items || []) {
    let d = byTool.get(item.toolUseId) || null;
    // An older dossier, without the tool_use id: the same question, near in time.
    if (!d && (item.kind === 'question' || item.kind === 'plan')) {
      const subject = item.kind === 'question' ? item.questions[0]?.question : planTitle(item.plan);
      d = loose.find((x) => !used.has(x.id) && x.kind === item.kind && x.subject && x.subject === subject && Math.abs(x.startedAt - item.at) < MATCH_WINDOW_MS) || null;
    }
    const merged = d ? { ...d, item, questions: d.questions } : { ...dossierOfItem(item, tab), item };
    if (d) used.add(d.id);
    if (item.kind === 'question') merged.questions = item.questions;
    if (item.kind === 'plan' && item.plan) merged.detail = item.plan;
    if (item.answeredAt) merged.at = Math.max(merged.at || 0, item.answeredAt);
    merged.decider = deciderOf(merged);
    out.push(merged);
  }
  for (const d of decisions || []) {
    if (used.has(d.id) || (d.toolUseId && items?.some((i) => i.toolUseId === d.toolUseId))) continue;
    out.push({ ...d, decider: deciderOf(d) });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** Filters on top of the journal's: who decided. */
function filterTimeline(list, f = {}) {
  const kept = J.filterDecisions(list, { ...f, statuses: f.statuses || [], agents: [] });
  const deciders = Array.isArray(f.deciders) ? f.deciders : [];
  const agents = Array.isArray(f.agents) ? f.agents : [];
  return kept.filter((d) => (!deciders.length || deciders.includes(d.decider))
    && (!agents.length || agents.includes(d.template || d.agentId)));
}

module.exports = {
  DECIDERS,
  USER_AGENT,
  createCollector,
  itemOf,
  pickedOptions,
  deciderOf,
  timelineOf,
  filterTimeline,
  planTitle,
};
