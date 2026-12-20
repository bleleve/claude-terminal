/**
 * What a topic's session sends up to its pilot, written short and drawn short.
 *
 * A report (PilotReports: work landed, a question for the user, work found
 * outside the session's own) becomes a user message in the pilot's
 * conversation. The pilot re-reads it on every turn after, for as long as it
 * lives, and the user scrolls past it. A done report used to carry the
 * session's whole account of its work, checks and run ids included, close to
 * a thousand tokens, wrapped in two sentences of prose. So a report carries
 * only what the pilot acts on, in a tag the chat recognises:
 *
 *   <pilot-report kind="done" from="Fix the export (ENG-12)" tab="t-12" title="Export is live">
 *   PR: https://github.com/acme/web/pull/41
 *   Proof: merge 1a2b3c4, deploy run 1234 green
 *   Unblocks ENG-13.
 *   Check it against the topic's plan and start what comes next; ...
 *   </pilot-report>
 *
 * and the chat folds it to one line (what kind, from whom, its title) that
 * opens on a click, live and when the transcript is replayed. Reports sent
 * before this format, in prose, are recognised by their first sentence and
 * folded the same way, so the pilots already open shrink too.
 *
 * The other way round, what a session writes to another (tab_send, or the
 * brief terminal_create opens it with) is wrapped by the app on its way in:
 *
 *   <session-message sender="pilot" from="Checkout plan" tab="t-3">
 *   The hold is lifted: fix F1 to F3 in one round, report when CI is green.
 *   </session-message>
 *
 * `sender` is "agent" for what one of the Autopilot's agents sends a session
 * (the Mechanic's fix for its pull request, `from` naming the agent), so
 * neither the session nor the user takes it for the user's own words;
 * "pilot" when it comes from the pilot of the receiver's topic,
 * or from the session of that topic that opened the receiver there and leads
 * it (terminal/topics.js leads), "session" for any other session (one of the
 * pilot's own, or a session the app cannot name). The lead's frame adds
 * `lead="true"`, and the chat labels it as the session that opened it rather
 * than "Pilot": the user reading the session would otherwise take it for the
 * topic's pilot, which it is not. The session reading it knows the user did not write it,
 * and the chat draws it apart from the user's prompts, open: it is the
 * instruction, short by rule, and a brief is read in full. A message is
 * never folded the way a report is.
 *
 * In the session that sends it, the same message is drawn in the same frame
 * with an arrow going out (sentHtml), folded to one line, in place of the
 * tool card its tab_send would otherwise be.
 */

'use strict';

const TAG = 'pilot-report';
const MESSAGE_TAG = 'session-message';
/** Who a message comes from: the topic's pilot, another session, or one of the Autopilot's agents. */
const SENDERS = ['pilot', 'session', 'agent'];

/** The kind as the pilot reads it, from the kind PilotReports files. */
const KIND_NAMES = { done: 'done', ready: 'ready', question: 'question', report: 'found-work', pr: 'second-pr', stalled: 'stalled', result: 'unread-result' };
const KIND_OF = Object.fromEntries(Object.entries(KIND_NAMES).map(([k, v]) => [v, k]));

/*
 * Either frame's own tag, wherever it appears in what a session wrote: a `<`
 * or an escaped `&lt;` (any depth of `&amp;`) right before `session-message`,
 * `pilot-report` or their closing forms, in any case, with spaces in between.
 * Left as it is, a body holding `</session-message>` would close the frame
 * early and what follows would read as the user's own words, to the session
 * reading it and in the chat; a body holding a whole frame would arrive from
 * whoever it names.
 */
const TAGS = `(?:${TAG}|${MESSAGE_TAG})`;
const TAG_START = new RegExp(`(<|&(?:amp;)*lt;)(?=\\s*\\/?\\s*${TAGS})`, 'gi');
const ESCAPED_TAG_START = new RegExp(`&((?:amp;)*)lt;(?=\\s*\\/?\\s*${TAGS})`, 'gi');

/**
 * What a session wrote, with every opening or closing frame tag in it turned
 * into `&lt;session-message` / `&lt;pilot-report`, so no tag of its own can
 * open or close a frame. An escape already there gets one more `amp;`, which
 * keeps it apart from the ones added here: `unneutralise` gives back exactly
 * what was written.
 */
const neutralise = (s) => String(s).replace(TAG_START, (m) => (m === '<' ? '&lt;' : `&amp;${m.slice(1)}`));
const unneutralise = (s) => String(s).replace(ESCAPED_TAG_START, (_, amps) => (amps ? `&${amps.slice(4)}lt;` : '<'));

/** An attribute value: one line, no double quote to close it early, no tag of its own. */
const attr = (v) => neutralise(String(v || '').replace(/"/g, '\'').replace(/\s+/g, ' ').trim());

/**
 * @param {{ kind: string, from: string, tab?: string, title?: string, lines: string[] }} report
 * @returns {string}
 */
function formatReport({ kind, from, tab = '', title = '', lines = [] }) {
  const attrs = [`kind="${KIND_NAMES[kind] || KIND_NAMES.report}"`, `from="${attr(from)}"`];
  if (tab) attrs.push(`tab="${attr(tab)}"`);
  if (title) attrs.push(`title="${attr(title)}"`);
  return [`<${TAG} ${attrs.join(' ')}>`, ...lines.filter(Boolean).map(neutralise), `</${TAG}>`].join('\n');
}

/**
 * What one session sends another, as the receiving session reads it.
 * @param {{ text: string, sender?: 'pilot'|'session', from?: string, tab?: string, lead?: boolean }} message
 *   lead: the pilot sender is the session of the topic that opened the
 *   receiver and leads it, not the topic's pilot
 * @returns {string}
 */
function formatMessage({ text, sender = 'session', from = '', tab = '', lead = false }) {
  // `sender` first: main reads a pilot's word by it (PilotGuard PILOT_FRAME).
  const attrs = [`sender="${SENDERS.includes(sender) ? sender : 'session'}"`];
  if (sender === 'pilot' && lead) attrs.push('lead="true"');
  if (from) attrs.push(`from="${attr(from)}"`);
  if (tab) attrs.push(`tab="${attr(tab)}"`);
  return [`<${MESSAGE_TAG} ${attrs.join(' ')}>`, neutralise(String(text ?? '').trim()), `</${MESSAGE_TAG}>`].join('\n');
}

// Attributes are read quote by quote: a tab may be called "Export -> CSV".
const BLOCK = new RegExp(`<(${TAG}|${MESSAGE_TAG}) ((?:[^>"\\n]|"[^"\\n]*")*)>\\n([\\s\\S]*?)\\n?</\\1>`, 'g');

function attrsOf(s) {
  const out = {};
  for (const m of s.matchAll(/(\w+)="([^"]*)"/g)) out[m[1]] = unneutralise(m[2]);
  return out;
}

/** The prose reports were sent in before, by their first sentence. */
const LEGACY = [
  [/^The session (.+?) of this topic reports that its work landed\. /, 'done'],
  [/^The session (.+?) of this topic waits on a decision only the user can make\b/, 'question'],
  [/^The session (.+?) found work outside its own and reported it here instead of doing it\./, 'report'],
  [/^The ticket session (.+?) tried to open a second pull request\b/, 'pr'],
];

function parseLegacy(text) {
  const reports = [];
  // Several held reports went as one message, split by a rule.
  for (const part of text.split('\n\n---\n\n')) {
    const hit = LEGACY.find(([re]) => re.test(part));
    if (!hit) return null;
    reports.push({
      kind: hit[1],
      from: part.match(hit[0])[1].replace(/"/g, ''),
      title: part.match(/\n\n\*\*(.+)\*\*(?:\n|$)/)?.[1] || '',
      body: part.trim(),
    });
  }
  return reports;
}

/**
 * The reports and messages a user message is made of, or null when it is
 * anything else (or one with something more around it, drawn as written).
 * @param {string} text
 * @returns {Array<{ kind: 'done'|'ready'|'question'|'report'|'pr'|'stalled'|'message', sender?: 'pilot'|'session', lead?: true, from: string, title: string, body: string }>|null}
 */
function parseRelayed(text) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const reports = [];
  const rest = text.replace(BLOCK, (_, tag, attrs, body) => {
    const at = attrsOf(attrs);
    if (tag === MESSAGE_TAG) {
      const pilot = at.sender === 'pilot';
      const sender = SENDERS.includes(at.sender) ? at.sender : 'session';
      reports.push({ kind: 'message', sender, ...(pilot && at.lead === 'true' ? { lead: true } : {}), from: at.from || '', title: '', body: unneutralise(body.trim()) });
    } else {
      reports.push({ kind: KIND_OF[at.kind] || 'report', from: at.from || '', title: at.title || '', body: unneutralise(body.trim()) });
    }
    return '';
  });
  if (reports.length) return rest.trim() ? null : reports;
  return parseLegacy(text);
}

/**
 * What a user message holds for naming its tab: what the other session wrote,
 * without the frame around it, or the text itself.
 * @param {string} text
 * @returns {string}
 */
function promptText(text) {
  const relayed = parseRelayed(text);
  return relayed ? relayed.map((r) => r.title || r.body).filter(Boolean).join('\n') : text;
}

const svg = (paths, cls) => `<svg class="${cls}" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
/** An arrow going in: this came into the session, from another one. */
const INCOMING_ICON = svg('<path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="m10 17 5-5-5-5"/><path d="M15 12H3"/>', 'chat-relayed-icon');
/** Points left when folded, down when open. */
const CHEVRON = svg('<path d="m15 18-6-6 6-6"/>', 'chat-relayed-chevron');
/** An arrow going out: this session sent it to another. */
const OUTGOING_ICON = svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>', 'chat-relayed-icon');

/** Reports in one message from this many on fold into a single line. */
const GROUP_MIN = 3;
/**
 * The order a group's tally reads in: what asks something first (of the
 * user, then of the pilot: a session that stopped, one that waits on it),
 * then what came of the work.
 */
const TALLY_ORDER = ['question', 'stalled', 'pr', 'report', 'ready', 'done'];

function reportHtml(r, { escapeHtml, renderMarkdown, t }, { showFrom = true } = {}) {
  const message = r.kind === 'message';
  // A lead's message reads as the session that opened this one, not "Pilot".
  const label = message ? t(`pilotReports.relayed.${r.lead ? 'lead' : SENDERS.includes(r.sender) ? r.sender : 'session'}`) : t(`pilotReports.relayed.${r.kind}`);
  return `<details class="chat-relayed-report" data-kind="${escapeHtml(r.kind)}"${message ? ` data-sender="${escapeHtml(r.sender || 'session')}" open` : ''}><summary>`
    + INCOMING_ICON
    + `<span class="chat-relayed-kind">${escapeHtml(label)}</span>`
    + (r.from && showFrom ? `<span class="chat-relayed-from">${escapeHtml(r.from)}</span>` : '')
    + (r.title ? `<span class="chat-relayed-title">${escapeHtml(r.title)}</span>` : '')
    + CHEVRON
    + `</summary><div class="chat-msg-content">${renderMarkdown(r.body)}</div></details>`;
}

/**
 * One folded line per report, its body rendered once opened; a message open,
 * under a line saying who sent it. `<details>` keeps its state in an
 * attribute, so the transcript pruner rebuilding the entry from its outerHTML
 * keeps it open or shut.
 *
 * Several reports in one message (the held ones go together, once the pilot's
 * prompt is answered) fold into one line of their own: how many, from whom
 * when they share a sender, and how many of each kind. Opened, the reports
 * under it, without repeating a sender the line already names. Thirteen lines
 * that each repeat the session's full name were a wall in the transcript.
 */
function relayedHtml(reports, deps) {
  const { escapeHtml, t } = deps;
  if (reports.length < GROUP_MIN || reports.some((r) => r.kind === 'message')) {
    return reports.map((r) => reportHtml(r, deps)).join('');
  }
  const senders = new Set(reports.map((r) => r.from));
  const from = senders.size === 1 ? reports[0].from : '';
  const counts = {};
  for (const r of reports) counts[r.kind] = (counts[r.kind] || 0) + 1;
  const tally = TALLY_ORDER.filter((k) => counts[k])
    .map((k) => `<span class="chat-relayed-tally" data-kind="${k}">${escapeHtml(t(`pilotReports.relayed.${k}`))} <b>${counts[k]}</b></span>`)
    .join('');
  return `<details class="chat-relayed-report chat-relayed-group" data-kind="group"${counts.question ? ' data-question="true"' : ''}><summary>`
    + INCOMING_ICON
    + `<span class="chat-relayed-kind">${escapeHtml(t('pilotReports.relayed.group', { count: reports.length }))}</span>`
    + (from ? `<span class="chat-relayed-from">${escapeHtml(from)}</span>` : '')
    + `<span class="chat-relayed-tallies">${tally}</span>`
    + CHEVRON
    + `</summary><div class="chat-relayed-list">${reports.map((r) => reportHtml(r, deps, { showFrom: !from })).join('')}</div></details>`;
}

/**
 * The receiving tab's name, as tab_send's answer gives it
 * (`Sent to tab <id> (chat): "ENG-12 Split the export".`), so a replay names
 * a tab that has closed since.
 * @param {string} output
 * @returns {string}
 */
function sentToName(output) {
  const m = /^Sent to tab \S+ \([^)]*\): ("(?:[^"\\]|\\.)*")/.exec(String(output || '').trim());
  if (!m) return '';
  try { return JSON.parse(m[1]); } catch (e) { return ''; }
}

/**
 * What this session sent another (its tab_send), in the sending session's
 * chat: the same frame as what comes in, with an arrow going out, folded to
 * one line (to whom, how it starts), the text once opened. In place of a
 * "Tab Send" tool card that said neither. `error`: what tab_send answered
 * when the message did not go.
 * @param {{ to?: string, text?: string, error?: string }} sent
 */
function sentHtml({ to = '', text = '', error = '' }, { escapeHtml, renderMarkdown, t }) {
  const body = String(text || '').trim();
  const first = (body.split('\n').find((l) => l.trim()) || '').replace(/[`*_#>]/g, '').trim();
  return `<details class="chat-relayed-report" data-kind="sent"${error ? ' data-failed="true"' : ''}><summary>`
    + OUTGOING_ICON
    + `<span class="chat-relayed-kind">${escapeHtml(t(error ? 'pilotReports.relayed.notSent' : 'pilotReports.relayed.to'))}</span>`
    + `<span class="chat-relayed-from">${escapeHtml(to || t('pilotReports.relayed.otherTab'))}</span>`
    + (first ? `<span class="chat-relayed-title">${escapeHtml(first)}</span>` : '')
    + CHEVRON
    + `</summary><div class="chat-msg-content">${renderMarkdown(body)}</div>`
    + (error ? `<div class="chat-relayed-error">${escapeHtml(error)}</div>` : '')
    + '</details>';
}

module.exports = { formatReport, formatMessage, parseRelayed, promptText, relayedHtml, sentHtml, sentToName };
