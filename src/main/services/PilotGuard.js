'use strict';

/**
 * One pull request per ticket session, and what falls outside it goes up to
 * the topic's pilot (renderer/services/PilotReports.js).
 *
 * A ticket session (a "child": opened for one ticket, in a topic that has a
 * pilot, renderer/services/TicketSessions.js) is told in its brief that it
 * opens one pull request, for its ticket, and that anything else it comes
 * across (a bug, a follow-up) is reported to the pilot with the
 * `pilot_report` tool instead of done there. Two SDK hooks on every chat
 * session hold it to that:
 *
 *   - `pilot_report` (the Claude Terminal MCP server's tool): the report is
 *     handed to the renderer, which shows it in the pilot, and the call goes
 *     through marked as delivered, so the tool can say where it went. The
 *     MCP server cannot tell which session called it; the hook can.
 *   - Opening a pull request (`gh pr create`, `glab mr create`,
 *     `hub pull-request`, an MCP tool named `create_pull_request` or
 *     `create_merge_request`) when the session already has one: refused,
 *     with a reason the model can act on, and what it was about to open
 *     goes to the pilot the same way. The first one goes through.
 *
 * The same hooks stamp the calling tab on `terminal_create`, so a session
 * another one opens joins its caller's topic (renderer/features/mcpTabCreate.js):
 * the server cannot tell that either. The stamp changes the input only; the
 * call still goes through the session's permissions.
 *
 * Whether a tab is a child is asked of the renderer when it matters, not
 * fixed at start: a topic can get its pilot after its sessions started.
 * Outside a child nothing changes. A failure here never blocks a session:
 * the hook then lets the call through, as before this existed.
 *
 * The pull requests a session already has: those its transcript shows it
 * opened (SessionActivityService, which survives a restart), and those this
 * process saw it open since.
 */

const sessionActivity = require('./SessionActivityService');

/** Only these reach the hooks; the CLI matches the pattern against the tool name. */
const MATCHER = 'Bash|mcp__.*';
const REPORT_TOOL = /^mcp__.+__pilot_report$/;
const CREATE_TOOL = /^mcp__.+__terminal_create$/;
const PR_TOOL = /^mcp__.+__(create_pull_request|create_merge_request)$/i;
const PR_COMMAND = /(^|[\s;&|(`])(gh\s+pr\s+create|glab\s+mr\s+create|hub\s+pull-request)(?=\s|$)/;
// The short flags differ from one CLI to the next: `-b` is gh's body and
// glab's and hub's base branch, `-d` gh's draft and glab's description.
const CLI_FLAGS = {
  gh: { title: ['--title', '-t'], body: ['--body', '-b'], head: ['--head', '-H'], base: ['--base', '-B'] },
  glab: { title: ['--title', '-t'], body: ['--description', '-d'], head: ['--source-branch', '-s'], base: ['--target-branch', '-b'] },
  hub: { title: [], body: ['--message', '-m'], head: ['--head', '-h'], base: ['--base', '-b'] },
};
const PR_URL = /https:\/\/[^\s"'<>)\]]+\/(?:pull|merge_requests)\/\d+/g;
const MAX_TEXT = 4000;

const clip = (s, n = MAX_TEXT) => {
  const text = typeof s === 'string' ? s.trim() : '';
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

/**
 * The value of a command-line flag: `--title "a b"`, `-t 'a'`, `--base=main`.
 * A body handed over through a heredoc (`"$(cat <<'EOF' … EOF)"`) is
 * unwrapped to its text.
 */
function flagValue(command, names) {
  for (const name of names) {
    const re = new RegExp(`(?:^|\\s)${name.replace(/-/g, '\\-')}(?:=|\\s+)(?:"((?:[^"\\\\]|\\\\.)*)"|'([^']*)'|(\\S+))`);
    const m = re.exec(command);
    if (!m) continue;
    let value = m[1] !== undefined ? m[1].replace(/\\(["\\$`])/g, '$1') : (m[2] !== undefined ? m[2] : m[3]);
    const heredoc = /^\$\(cat\s+<<-?\s*['"]?(\w+)['"]?\n([\s\S]*?)\n\s*\1\s*\)$/.exec(value);
    if (heredoc) value = heredoc[2];
    return value;
  }
  return null;
}

/**
 * Whether a tool call opens a pull request, and what it says about it.
 * @returns {null | { title: string, body: string, head: string, base: string, command: string }}
 */
function prAttempt(toolName, input) {
  const args = input && typeof input === 'object' ? input : {};
  if (toolName === 'Bash') {
    const command = typeof args.command === 'string' ? args.command : '';
    const m = PR_COMMAND.exec(command);
    if (!m) return null;
    const flags = CLI_FLAGS[m[2].split(/\s+/)[0]];
    return {
      title: clip(flagValue(command, flags.title) || '', 200),
      body: clip(flagValue(command, flags.body) || ''),
      head: clip(flagValue(command, flags.head) || '', 200),
      base: clip(flagValue(command, flags.base) || '', 200),
      command: clip(command),
    };
  }
  if (typeof toolName === 'string' && PR_TOOL.test(toolName)) {
    return {
      title: clip(String(args.title || ''), 200),
      body: clip(String(args.body || args.description || '')),
      head: clip(String(args.head || args.source_branch || ''), 200),
      base: clip(String(args.base || args.target_branch || ''), 200),
      command: '',
    };
  }
  return null;
}

const isReportTool = (toolName) => typeof toolName === 'string' && REPORT_TOOL.test(toolName);

/** Pull request URLs in a tool's response, whatever its shape. */
function prUrlsIn(response) {
  let text;
  try { text = typeof response === 'string' ? response : JSON.stringify(response); } catch { text = ''; }
  return [...new Set((text || '').replace(/\\n/g, '\n').match(PR_URL) || [])];
}

/** What the model reads when its second pull request is refused. */
function refusal(child, prs) {
  const pilot = child.pilot ? ` "${child.pilot}"` : '';
  return [
    `Refused: this session works on ${child.ticket} and opens one pull request, which it already has (${prs.join(', ')}).`,
    `What you were about to open was sent to the topic's pilot session${pilot}, which decides where that work goes.`,
    `Do not open it another way. Carry on with ${child.ticket}, and report anything else you find outside it with the mcp__claude-terminal__pilot_report tool.`,
  ].join(' ');
}

const allow = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput } });
// The input changed and nothing decided: the call goes through the session's
// permissions as it would have (the CLI applies an `updatedInput` that comes
// without a `permissionDecision` and runs its usual checks).
const stamp = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', updatedInput } });
const deny = (reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });

/**
 * @param {object} deps
 * @param {(tabId: string) => Promise<{ ticket: string, pilot: string }|null>} deps.askChild
 *   the renderer's answer: is this tab a child, and of which pilot
 * @param {(report: { tabId: string, report: object }) => void} deps.emit hands a report to the renderer
 * @param {(cwd: string, cliSessionId: string) => Promise<string[]>} [deps.prsOf]
 *   the pull requests the session's transcript shows it opened
 * @param {(...args: any[]) => void} [deps.log]
 */
function createPilotGuard({ askChild, emit, prsOf = transcriptPrs, log = (...a) => console.warn(...a) }) {
  /**
   * The hooks for one session.
   * @param {() => { tabId: string|null, cwd: string|null }} getContext read when a hook runs
   */
  function hooksFor(getContext) {
    const opened = new Set();
    const reported = new Set();

    async function pre(input) {
      try {
        const ctx = getContext() || {};
        if (!ctx.tabId) return {};
        const toolName = input?.tool_name;
        const toolInput = input?.tool_input && typeof input.tool_input === 'object' ? input.tool_input : {};

        // A session opening another: say which tab asks, so the new one can
        // join its topic. Stamped, never allowed: opening a session stays
        // subject to this session's permissions.
        if (typeof toolName === 'string' && CREATE_TOOL.test(toolName)) {
          return stamp({ ...toolInput, callerTabId: ctx.tabId });
        }

        if (isReportTool(toolName)) {
          const child = await askChild(ctx.tabId);
          // Not a child: the tool itself says there is no pilot to report to.
          if (!child) return {};
          emit({ tabId: ctx.tabId, report: { kind: 'report', title: clip(String(toolInput.title || ''), 200), details: clip(String(toolInput.details || '')) } });
          return allow({ ...toolInput, delivered: true, pilot: child.pilot || '' });
        }

        const attempt = prAttempt(toolName, toolInput);
        if (!attempt) return {};
        const child = await askChild(ctx.tabId);
        if (!child) return {};
        const fromTranscript = await prsOf(ctx.cwd, input?.session_id).catch(() => []);
        const known = [...new Set([...(fromTranscript || []), ...opened])];
        if (!known.length) return {};
        // The model may try the same one again: the pilot hears of it once.
        const key = `${attempt.head}\n${attempt.title}\n${attempt.command}`;
        if (!reported.has(key)) {
          reported.add(key);
          emit({ tabId: ctx.tabId, report: { kind: 'pr', title: attempt.title, details: attempt.body || attempt.command, head: attempt.head, base: attempt.base, prs: known } });
        }
        return deny(refusal(child, known));
      } catch (e) {
        log('[PilotGuard] PreToolUse failed, letting the call through:', e?.message || e);
        return {};
      }
    }

    async function post(input) {
      try {
        if (prAttempt(input?.tool_name, input?.tool_input)) {
          for (const url of prUrlsIn(input?.tool_response)) opened.add(url);
        }
      } catch (e) {
        log('[PilotGuard] PostToolUse failed:', e?.message || e);
      }
      return {};
    }

    return {
      PreToolUse: [{ matcher: MATCHER, hooks: [pre] }],
      PostToolUse: [{ matcher: MATCHER, hooks: [post] }],
    };
  }

  return { hooksFor };
}

async function transcriptPrs(cwd, cliSessionId) {
  if (!cwd || !cliSessionId) return [];
  const activity = await sessionActivity.read(cwd, cliSessionId);
  return (activity?.prs || []).map((p) => p.url).filter(Boolean);
}

module.exports = { createPilotGuard, prAttempt, prUrlsIn, refusal, isReportTool, flagValue, MATCHER };
