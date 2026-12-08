'use strict';

/**
 * What a topic's sessions send up to its pilot (renderer/services/PilotReports.js).
 *
 * A session reports to its topic's pilot with the Claude Terminal MCP
 * server's `pilot_report` tool: that its own work landed (`done`, the
 * handoff), or work it found outside its own (a bug, a follow-up). The MCP
 * server cannot tell which session called it; an SDK hook on every chat
 * session can. On `pilot_report` the hook asks the renderer, which knows the
 * topics, whether the tab has a pilot to report to (its topic's, or for a
 * session outside any topic, the pilot of the topic it names); if so the
 * report is handed to the renderer and the call goes through marked
 * delivered, so the tool can say where it went.
 *
 * A session may open as many pull requests as its work needs: a migration
 * shipped ahead of the change that uses it, a fix split in two. This hook
 * used to refuse a ticket session's second one; the user lifted that rule
 * (2026-12-08). What tells the Ground crew a session's work is over is its
 * tickets, not a count of pull requests (renderer/services/AutopilotCrew.js).
 *
 * Whether a tab has a pilot is asked of the renderer when it matters, not
 * fixed at start: a topic can get its pilot after its sessions started. A
 * failure here never blocks a session: the hook then lets the call through,
 * and the tool says nothing was delivered.
 */

/** Only these reach the hook; the CLI matches the pattern against the tool name. */
const MATCHER = 'mcp__.*';
const REPORT_TOOL = /^mcp__.+__pilot_report$/;
const MAX_TEXT = 4000;

const clip = (s, n = MAX_TEXT) => {
  const text = typeof s === 'string' ? s.trim() : '';
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
};

const isReportTool = (toolName) => typeof toolName === 'string' && REPORT_TOOL.test(toolName);

const allow = (updatedInput) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput } });

/**
 * @param {object} deps
 * @param {(tabId: string, opts?: { topic?: string }) => Promise<{ ticket: string, pilot: string, ticketSession?: boolean }|null>} deps.askChild
 *   the renderer's answer: is this tab in a topic with a pilot (or, for a
 *   report naming one, is there an open topic of that name), and which pilot
 * @param {(report: { tabId: string, report: object }) => void} deps.emit hands a report to the renderer
 * @param {(...args: any[]) => void} [deps.log]
 */
function createPilotGuard({ askChild, emit, log = (...a) => console.warn(...a) }) {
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
        if (!isReportTool(toolName)) return {};

        // A session outside any topic may name the one it works for.
        const topic = typeof toolInput.topic === 'string' ? clip(toolInput.topic, 80) : '';
        const child = await askChild(ctx.tabId, topic ? { topic } : undefined);
        // No pilot to report to: the tool itself says so.
        if (!child) return {};
        const done = toolInput.done === true;
        emit({ tabId: ctx.tabId, report: { kind: done ? 'done' : 'report', title: clip(String(toolInput.title || ''), 200), details: clip(String(toolInput.details || '')), ...(topic ? { topic } : {}) } });
        return allow({ ...toolInput, delivered: true, pilot: child.pilot || '' });
      } catch (e) {
        log('[PilotGuard] PreToolUse failed, letting the call through:', e?.message || e);
        return {};
      }
    }

    return {
      PreToolUse: [{ matcher: MATCHER, hooks: [pre] }],
    };
  }

  return { hooksFor };
}

module.exports = { createPilotGuard, isReportTool, MATCHER };
