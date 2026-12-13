/**
 * AutopilotService: runs each project's pack of agents on what its chat
 * sessions are blocked on (design/autopilot.md, model in shared/autopilot.js).
 *
 * It is ChatService's permission observer. When a session waits on a question
 * or a plan, and the project's pack has an agent on shift for it, the agent
 * runs once: the blockage, the tail of the session's transcript and its
 * instructions, in a one-off Claude call with no tool that can change the
 * project. What it returns is a proposal. In ASK the proposal waits for the
 * user, on the board's card and in the session, and Confirm applies it
 * through ChatService.resolvePermission, the path Control Tower and the
 * remote PWA already take. However the user answers in the end, the answer is
 * compared with the proposal: that is the agent's accuracy, kept per project
 * and agent.
 *
 * In AUTO the agent applies its proposal itself, through the same call,
 * unless something holds it for the user: a gate (security, secrets,
 * migrations...: shared/autopilot.js) or the hourly cap. A held proposal
 * waits like an ASK one and says why. Every answer given alone is logged,
 * which is both "answered alone today" and what the cap counts.
 *
 * The crew (the Ground crew, later the Mechanic) does not wait on a prompt:
 * it watches topics and pull requests, which only the renderer knows, and
 * acts there (services/AutopilotCrew.js). What it proposed, how the user
 * took it and what it did alone come back here through crewRecord and
 * crewHandled, so its accuracy, its trust ladder, its hourly cap and the
 * day's log are the same as the Navigator's; and each state it settled is
 * remembered (`seen`), so it is never proposed again.
 *
 * ~/.claude-terminal/autopilot.json is the only copy of the packs, their
 * stats, the rules they learnt, that log and the states settled. Absent is a fresh start; present
 * and unreadable latches saving off for the session, so an empty store never
 * overwrites the user's.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const A = require('../../shared/autopilot');

/** An agent reads; it never changes the project. */
const MUTATING_TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'KillShell', 'Task', 'TodoWrite'];
const MAX_TURNS = 6;
const HISTORY_LIMIT = 40;
const SAVE_DEBOUNCE_MS = 500;
const HOUR_MS = 60 * 60 * 1000;

class AutopilotService {
  constructor() {
    this.store = A.emptyStore();
    this.loadFailed = false;
    /** requestId -> the proposal for a prompt a session waits on */
    this.proposals = new Map();
    this.chat = null;
    this.mainWindow = null;
    this.loadHistory = null;
    this._saveTimer = null;
    this._file = null;
    this._agentsDir = null;
  }

  /**
   * @param {{ chatService: Object, mainWindow?: Object, loadHistory?: Function, file?: string, agentsDir?: string }} deps
   *   `agentsDir`: the user's agents (Capacités > Agents), ~/.claude/agents by default
   */
  init({ chatService, mainWindow = null, loadHistory = null, file = null, agentsDir = null }) {
    this.chat = chatService;
    this.mainWindow = mainWindow;
    this.loadHistory = loadHistory || require('../ipc/claude.ipc').loadSessionHistory;
    this._file = file || path.join(require('../utils/paths').dataDir, 'autopilot.json');
    this._agentsDir = agentsDir || path.join(require('../utils/paths').claudeDir, 'agents');
    this.load();
    chatService.setPermissionObserver(this);
  }

  setMainWindow(win) {
    this.mainWindow = win;
  }

  // ── Store ──────────────────────────────────────────────────────────────────

  load() {
    try {
      if (!fs.existsSync(this._file)) return;
      const content = fs.readFileSync(this._file, 'utf8');
      if (!content || !content.trim()) throw new Error('file is empty');
      this.store = A.normalizeStore(JSON.parse(content));
    } catch (e) {
      this.loadFailed = true;
      console.error('[Autopilot] autopilot.json unreadable, nothing is saved this session:', e.message);
    }
  }

  save() {
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow(), SAVE_DEBOUNCE_MS);
  }

  saveNow() {
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    if (this.loadFailed) return;
    const tmp = this._file + '.tmp';
    try {
      fs.mkdirSync(path.dirname(this._file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify(this.store, null, 2), 'utf8');
      fs.renameSync(tmp, this._file);
    } catch (e) {
      console.error('[Autopilot] save failed:', e.message);
    }
  }

  _send(channel, payload) {
    try {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) this.mainWindow.webContents.send(channel, payload);
    } catch (e) { /* window going away */ }
  }

  _changed() {
    this.save();
    this._send('autopilot-changed', this.state());
  }

  /** What the renderer shows: the store and the proposals standing. */
  state() {
    return {
      store: this.store,
      loadFailed: this.loadFailed,
      proposals: [...this.proposals.values()].map(publicProposal),
    };
  }

  // ── Observer (ChatService) ─────────────────────────────────────────────────

  onRequest({ requestId, sessionId, toolName, input, session }) {
    const kind = A.kindOf(toolName);
    if (!kind || !session?.projectId) return;
    const agent = A.agentFor(this.store, session.projectId, kind);
    if (!agent) return;
    const proposal = {
      requestId, sessionId, kind, input,
      projectId: session.projectId,
      agentId: agent.id,
      template: agent.template,
      agentName: agent.name || null,
      tabId: session.tabId || null,
      status: 'thinking',
      at: Date.now(),
    };
    this.proposals.set(requestId, proposal);
    this._send('autopilot-proposal', publicProposal(proposal));
    this._propose(proposal, agent, session).catch((e) => console.error('[Autopilot] proposal failed:', e.message));
  }

  /**
   * A report a topic's session sent its pilot (renderer PilotReports.deliver):
   * the Navigator decides what becomes of it, as it answers a prompt. The
   * pilot's chat session, if it runs, gives the conversation and the account;
   * else the agent reads the report alone, in the pilot's folder.
   * @param {{ projectId: string, tabId: string, cwd?: string, report: Object, canTicket?: boolean }} args
   */
  onReport({ projectId, tabId, cwd = null, report, canTicket = false } = {}) {
    if (!projectId || !tabId || !report?.id) return { success: false, error: 'A report needs its project, its pilot and an id' };
    const requestId = `report:${report.id}`;
    if (this.proposals.has(requestId)) return { success: true, requestId };
    const agent = A.agentFor(this.store, projectId, A.REPORT_KIND);
    if (!agent) return { success: true, requestId: null };
    const live = [...(this.chat?.sessions?.values?.() || [])].find((s) => s?.tabId === tabId) || null;
    // The shape ChatService hands the observer (onRequest's `session`).
    const session = live
      ? { cwd: live.cwd || cwd, projectId, accountId: live.accountId || null, tabId, cliSessionId: live.sdkSessionId || live.resumedCliSessionId || null }
      : { cwd, projectId, accountId: null, tabId, cliSessionId: null };
    const proposal = {
      requestId, sessionId: null, kind: A.REPORT_KIND,
      input: { report, canTicket: !!canTicket },
      projectId, agentId: agent.id, template: agent.template, agentName: agent.name || null,
      tabId, reportId: report.id, status: 'thinking', at: Date.now(),
    };
    this.proposals.set(requestId, proposal);
    this._send('autopilot-proposal', publicProposal(proposal));
    this._propose(proposal, agent, session).catch((e) => console.error('[Autopilot] report proposal failed:', e.message));
    return { success: true, requestId };
  }

  /**
   * What became of a report, from the renderer: the user's own choice on its
   * card, or the agent's applied there. Its accuracy is counted like a
   * prompt's answer.
   */
  reportSettled({ requestId, decision } = {}) {
    if (typeof requestId !== 'string' || !requestId.startsWith('report:')) return { success: false, error: 'Not a report' };
    this.onResolved(requestId, { decision }, 'answered');
    return { success: true };
  }

  /** Have the renderer do with a report what the agent decided; it reports back (reportSettled). */
  _applyReport(p) {
    if (!this.mainWindow || this.mainWindow.isDestroyed?.()) return false;
    this._send('autopilot-apply-report', { requestId: p.requestId, tabId: p.tabId, reportId: p.reportId, decision: p.proposal.decision, by: p.appliedBy || null, agent: p.agentName || null, template: p.template || null });
    return true;
  }

  async _propose(p, agent, session) {
    const lessons = A.lessonsFor(this.store, p.projectId, agent.id);
    // The model runs only where a rule of the user's may change the answer: a
    // question the session marks "(Recommended)" takes that answer unless a
    // rule's words reach it, and a "leave it to me" rule keeps what it reaches
    // for the user, with no model at all (shared/autopilot.js routeQuestions).
    const route = p.kind === 'question' ? A.routeQuestions(p.input, lessons) : null;
    const whole = route ? null : A.routeWhole(p.kind, p.input, lessons);
    const asked = route ? route.ask : null;
    const rules = route ? route.rules : whole.rules;
    const leftBy = route ? route.leftBy : whole.handoff;

    let raw = null;
    if (asked ? asked.length : !whole.handoff) {
      let history = [];
      try {
        if (session.cwd && session.cliSessionId) {
          history = (await this.loadHistory(session.cwd, session.cliSessionId, { limit: HISTORY_LIMIT }))?.messages || [];
        }
      } catch (e) { /* no context is still a question to answer */ }

      try {
        const { instructions, model } = this.resolveAgent(agent);
        raw = await this.chat.runSinglePrompt({
          cwd: session.cwd,
          prompt: A.buildPrompt({ agent: { ...agent, instructions }, kind: p.kind, input: asked ? { ...p.input, questions: asked } : p.input, history, lessons: rules }),
          model,
          maxTurns: MAX_TURNS,
          accountId: session.accountId || null,
          disallowedTools: MUTATING_TOOLS,
          outputFormat: { type: 'json_schema', schema: A.PROPOSAL_SCHEMA },
        });
      } catch (e) {
        p.status = 'failed';
        p.error = e.message;
      }
    }
    // Answered (or gone) while the agent thought: nothing left to propose.
    if (this.proposals.get(p.requestId) !== p) return;
    if (p.status !== 'failed') {
      const proposal = A.normalizeProposal(p.kind, p.input, raw, { route });
      if (!proposal) {
        p.status = 'abstained';
        // Why, for the card: "no answer" alone reads like a fault. A rule
        // that left it to the user says so by itself.
        if (typeof raw?.reason === 'string' && raw.reason.trim()) p.reason = raw.reason.trim().slice(0, 600);
        if (leftBy) p.rule = leftBy.text;
      } else {
        p.proposal = proposal;
        p.status = 'ready';
        if (this._answerAlone(p)) return;
        A.recordStat(this.store.stats, A.statsKey(p.projectId, p.agentId), 'proposed');
      }
    }
    // What the agent made of it goes in the journal, whatever it was: a
    // proposal (held or not), nothing to say, or a failure.
    this._journal(p, p.status === 'ready' ? (p.held ? 'held' : 'proposed') : p.status);
    this._changed(); // the strip's counts and the journal move
    this._send('autopilot-proposal', publicProposal(p));
  }

  /**
   * In AUTO, apply a ready proposal without the user, unless a gate or the
   * hourly cap holds it (then `p.held` says which). Read the agent again: its
   * mode, its switch or the shift may have moved while it thought.
   * @returns {boolean} whether the session got its answer
   */
  _answerAlone(p) {
    const agent = A.agentIn(this.store, p.projectId, p.agentId);
    if (!this.store.onShift || !agent?.enabled || agent.mode !== 'auto') return false;
    const gate = A.gateOf(p.kind, p.input, p.proposal);
    if (gate) { p.held = { reason: 'gate', gate }; return false; }
    // Some questions are left to the user: the session cannot have half an answer.
    if (p.proposal.missing?.length) { p.held = { reason: 'partial' }; return false; }
    // A ticket is a write in the tracker others read: only ever proposed.
    if (p.kind === A.REPORT_KIND && p.proposal.decision === 'ticket') { p.held = { reason: 'ticket' }; return false; }
    if (A.handledSince(this.store.log, p.agentId, Date.now() - HOUR_MS) >= A.AUTO_CAP_PER_HOUR) {
      p.held = { reason: 'cap', cap: A.AUTO_CAP_PER_HOUR };
      return false;
    }
    p.appliedBy = 'auto';
    // The board and the session hear it from the cleared event, which carries
    // the proposal: resolvePermission settles it synchronously. A report is
    // dealt with in the renderer, which says so (reportSettled).
    // `auto`: nobody answered for the user, so ChatService does not take this
    // answer as the user's decision (PilotGuard: a ticket stays the user's).
    const applied = p.kind === A.REPORT_KIND
      ? this._applyReport(p)
      : this.chat.resolvePermission(p.requestId, A.toPermissionResult(p.kind, p.input, p.proposal), { auto: true });
    if (!applied) {
      p.appliedBy = null;
      return false;
    }
    A.logHandled(this.store, {
      projectId: p.projectId, agentId: p.agentId, template: p.template, agentName: p.agentName, kind: p.kind,
      proposal: { decision: p.proposal.decision, answers: p.proposal.answers, feedback: p.proposal.feedback },
    });
    this._journal(p, 'handled');
    this._changed();
    return true;
  }

  /**
   * An agent's instructions and model as they stand now, read when it
   * proposes so an edit counts at once:
   *   - a template (the Navigator): the user's copy in
   *     ~/.claude-terminal/agents/autopilot/<template>.md if they edited it,
   *     else the template's own instructions;
   *   - one of the user's agents (`agentRef`): its file in ~/.claude/agents,
   *     `<name>.md` or `<name>/AGENT.md`, as Claude Code keeps them. A file
   *     gone is an error the proposal reports, not a silent fallback;
   *   - an older inline agent: what it carries.
   * No model, `inherit` or `default` means A.AGENT_DEFAULT_MODEL (Sonnet),
   * never the session's: each proposal is a fresh session, so the session's
   * model was the CLI's default, Opus, at about 76k tokens of prompt a call.
   * @returns {{ instructions: string, model: string }}
   */
  resolveAgent(agent) {
    const pick = (file) => {
      const f = A.parseAgentFile(fs.readFileSync(file, 'utf8'));
      return { instructions: f.instructions, model: A.agentModel(f.model) };
    };
    if (agent.agentRef) {
      for (const file of [path.join(this._agentsDir, `${agent.agentRef}.md`), path.join(this._agentsDir, agent.agentRef, 'AGENT.md')]) {
        if (fs.existsSync(file)) return pick(file);
      }
      throw new Error(`The agent "${agent.agentRef}" is not in ${this._agentsDir} any more`);
    }
    if (agent.template && !A.isRule(agent)) {
      const file = path.join(path.dirname(this._file), ...A.AGENTS_SUBDIR, `${agent.template}.md`);
      if (fs.existsSync(file)) {
        const own = pick(file);
        return { instructions: own.instructions || A.instructionsOf(agent), model: own.model };
      }
    }
    return { instructions: A.instructionsOf(agent), model: A.AGENT_DEFAULT_MODEL };
  }

  /** A line in the journal for one of the Navigator's prompts. */
  _journal(p, event, by = null) {
    A.journalAdd(this.store, {
      projectId: p.projectId, agentId: p.agentId, template: p.template, agentName: p.agentName,
      kind: p.kind, event, proposal: p.proposal || null, subject: A.subjectOf(p.kind, p.input),
      tabId: p.tabId || null, held: p.held || null, by,
    });
  }

  onResolved(requestId, result, reason) {
    const p = this.proposals.get(requestId);
    if (!p) return;
    this.proposals.delete(requestId);
    // An answer given alone is not a guess the user checked: no accuracy.
    if (p.status === 'ready' && reason === 'answered' && p.appliedBy !== 'auto') {
      const outcome = A.outcomeOf(p.kind, p.proposal, result);
      A.recordStat(this.store.stats, A.statsKey(p.projectId, p.agentId), outcome);
      // Answered on the card by the user, the session got nothing from the agent.
      this._journal(p, outcome, p.appliedBy === 'confirm' ? 'confirm' : 'user');
      if (outcome === 'changed' && p.kind === 'question') this._learnFrom(p, result);
      this._changed();
    }
    // Who answered stays on the session's card once the prompt is gone.
    this._send('autopilot-proposal-cleared', { requestId, applied: p.appliedBy ? publicProposal(p) : null });
  }

  /**
   * Keep what the user answered instead of the proposal, for the agent to
   * learn rules from, and offer to learn every LEARN_EVERY new ones in a
   * project (the renderer's toast, `autopilot-learn`).
   */
  _learnFrom(p, result) {
    const entries = A.correctionsOf(p.input, p.proposal, result).map((c) => ({ ...c, projectId: p.projectId, agentId: p.agentId }));
    if (!entries.length) return;
    A.correctionsAdd(this.store, entries);
    const fresh = A.newCorrections(this.store, p.projectId, p.agentId).length;
    if (Math.floor(fresh / A.LEARN_EVERY) > Math.floor((fresh - entries.length) / A.LEARN_EVERY)) {
      this._send('autopilot-learn', { projectId: p.projectId, agentId: p.agentId, template: p.template, agentName: p.agentName, count: fresh });
    }
  }

  /**
   * Read an agent's latest corrections in a project (in every project with
   * none) and suggest a few rules, each scoped by its words, for the user to
   * accept, edit or drop: nothing is added here. One call, with no
   * transcript and no tool, run from the app's data folder so no project's
   * CLAUDE.md is read either.
   * @returns {Promise<{ success: boolean, rules?: Array, read?: number, error?: string }>}
   */
  async suggestLessons({ projectId = null, agentId } = {}) {
    const corrections = A.correctionsFor(this.store, projectId, agentId).slice(-A.LEARN_READS);
    if (!corrections.length) return { success: false, error: 'No corrections to learn from yet' };
    const agent = projectId ? A.agentIn(this.store, projectId, agentId) : this.store.defaults.agents.find((a) => a.id === agentId);
    if (!agent || A.isRule(agent)) return { success: false, error: 'This agent follows a rule of the app and learns nothing' };
    let model = A.AGENT_DEFAULT_MODEL;
    try { model = this.resolveAgent(agent).model; } catch (e) { /* its file is gone: the default model still reads corrections */ }
    const lessons = projectId ? A.lessonsFor(this.store, projectId, agentId)
      : Object.entries(this.store.lessons).filter(([key]) => key.endsWith(`:${agentId}`)).flatMap(([, list]) => list);
    const raw = await this.chat.runSinglePrompt({
      cwd: path.dirname(this._file),
      prompt: A.buildLearnPrompt({ corrections, lessons }),
      model,
      maxTurns: MAX_TURNS,
      disallowedTools: MUTATING_TOOLS,
      outputFormat: { type: 'json_schema', schema: A.LEARN_SCHEMA },
    });
    // Looked at: the offer counts again from here, whatever the user keeps.
    this.store.learntAt[A.statsKey(projectId || A.EVERY_PROJECT, agentId)] = Date.now();
    this._changed();
    return { success: true, rules: A.normalizeSuggestions(raw), read: corrections.length };
  }

  /**
   * Read a finished session's last message, which nobody read, before the
   * Ground crew closes it in AUTO (services/AutopilotCrew.js): routine, or a
   * line its pilot must hear first. The Navigator that watches the topic
   * reads it, on its model; one call, with no transcript and no tool, run
   * from the app's data folder so no project's CLAUDE.md is read either.
   * @returns {Promise<{ success: boolean, important?: boolean, line?: string, error?: string }>}
   */
  async triageResult({ projectId, agentId, session = '', text = '' } = {}) {
    const agent = this._crewAgent(projectId, agentId, A.STALL_KIND);
    if (!agent) return { success: false, error: 'No Navigator watches this topic' };
    if (typeof text !== 'string' || !text.trim()) return { success: false, error: 'Nothing to read' };
    let model = A.AGENT_DEFAULT_MODEL;
    try { model = this.resolveAgent(agent).model; } catch (e) { /* its file is gone: the default model still reads */ }
    try {
      const raw = await this.chat.runSinglePrompt({
        cwd: path.dirname(this._file),
        prompt: A.buildTriagePrompt({ session, text }),
        model,
        maxTurns: MAX_TURNS,
        disallowedTools: MUTATING_TOOLS,
        outputFormat: { type: 'json_schema', schema: A.TRIAGE_SCHEMA },
      });
      const read = A.normalizeTriage(raw);
      return read ? { success: true, ...read } : { success: false, error: 'No reading came back' };
    } catch (e) {
      return { success: false, error: e.message };
    }
  }

  // ── The user on a proposal ─────────────────────────────────────────────────

  /** Apply a proposal: the session gets the answer the agent proposed. */
  confirm(requestId) {
    const p = this.proposals.get(requestId);
    if (!p || p.status !== 'ready') return { success: false, error: 'No proposal ready for this request' };
    // Answered in part: the question card is pre-filled instead, and the user completes it.
    if (p.proposal?.missing?.length) return { success: false, error: 'This proposal leaves questions to the user' };
    p.appliedBy = 'confirm';
    const ok = p.kind === A.REPORT_KIND
      ? this._applyReport(p)
      : this.chat.resolvePermission(requestId, A.toPermissionResult(p.kind, p.input, p.proposal));
    if (!ok) p.appliedBy = null;
    return ok ? { success: true } : { success: false, error: 'The session no longer waits on this' };
  }

  /** Set a proposal aside: the prompt stays the user's, and the agent was wrong. */
  dismiss(requestId) {
    const p = this.proposals.get(requestId);
    if (!p) return { success: false, error: 'No proposal for this request' };
    this.proposals.delete(requestId);
    if (p.status === 'ready') {
      A.recordStat(this.store.stats, A.statsKey(p.projectId, p.agentId), 'rejected');
      this._journal(p, 'rejected');
      this._changed();
    }
    this._send('autopilot-proposal-cleared', { requestId });
    return { success: true };
  }

  // ── Packs ──────────────────────────────────────────────────────────────────

  /** End shift (false) or start it (true): every agent of every pack. */
  setOnShift(onShift) {
    this.store.onShift = !!onShift;
    this._changed();
    return { success: true };
  }

  _project(projectId) {
    const projects = this.store.projects;
    return projects[projectId] || (projects[projectId] = { overrides: {}, agents: [] });
  }

  /**
   * Switch an agent on or off. In the default pack (projectId null) it writes
   * the agent; in a project, an agent of its own is written, one from the
   * default pack gets an override.
   */
  setAgentEnabled({ projectId = null, agentId, enabled }) {
    const target = this._agentTarget(projectId, agentId);
    if (!target) return { success: false, error: 'No such agent' };
    target.write({ enabled: !!enabled });
    this._changed();
    return { success: true };
  }

  /**
   * ASK or AUTO. Like the switch: the default pack writes the agent, a project
   * an override for the default pack's agents. Only ever the user's click: the
   * trust ladder suggests AUTO, it never sets it.
   */
  setAgentMode({ projectId = null, agentId, mode }) {
    if (!A.MODES.includes(mode)) return { success: false, error: 'Unknown mode' };
    const target = this._agentTarget(projectId, agentId);
    if (!target) return { success: false, error: 'No such agent' };
    target.write({ mode });
    this._changed();
    return { success: true };
  }

  /**
   * The Mechanic's relay to remote sessions, on or off. Like the mode: the
   * default pack writes the agent, a project an override. Off, a pull request
   * only a remote session can fix is a notification to the user instead.
   */
  setRemoteFixes({ projectId = null, agentId, enabled }) {
    const agent = projectId ? A.agentIn(this.store, projectId, agentId) : this.store.defaults.agents.find((a) => a.id === agentId);
    if (agent?.template !== 'mechanic') return { success: false, error: 'Only the Mechanic relays to remote sessions' };
    const target = this._agentTarget(projectId, agentId);
    if (!target) return { success: false, error: 'No such agent' };
    target.write({ remoteFixes: !!enabled });
    this._changed();
    return { success: true };
  }

  // ── The crew (renderer side) ───────────────────────────────────────────────

  /**
   * The agent a renderer report comes from, if it may send one about `kind`.
   * The Ground crew and the Mechanic are crew agents whole; the Navigator
   * takes one crew kind (a topic that stalled), so its reports must say they
   * are about that: its answers to prompts never come from the renderer.
   */
  _crewAgent(projectId, agentId, kind = null) {
    const agent = projectId && A.agentIn(this.store, projectId, agentId);
    if (!agent || !agent.kinds.some((k) => A.CREW_KINDS.includes(k))) return null;
    if (kind) return A.CREW_KINDS.includes(kind) && agent.kinds.includes(kind) ? agent : null;
    return A.isRule(agent) ? agent : null;
  }

  /**
   * A crew proposal made, or how the user took it ('unchanged' on Confirm,
   * 'rejected' on Dismiss). An answer settles the state: `key` is not
   * proposed again, nor are `seenKeys` (the sessions the user unticked to
   * keep open).
   */
  crewRecord({ projectId, agentId, outcome, key = null, seenKeys = [], entry = null }) {
    if (!['proposed', 'unchanged', 'changed', 'rejected'].includes(outcome)) return { success: false, error: 'Unknown outcome' };
    const agent = this._crewAgent(projectId, agentId, entry?.kind || null);
    if (!agent) return { success: false, error: 'No crew agent here' };
    A.recordStat(this.store.stats, A.statsKey(projectId, agentId), outcome);
    if (outcome !== 'proposed') for (const k of [key, ...(Array.isArray(seenKeys) ? seenKeys : [])]) if (k) A.markSeen(this.store, k);
    // The crew's answers only ever come from its Confirm: it acted on the session.
    const by = outcome === 'unchanged' || outcome === 'changed' ? 'confirm' : null;
    this._crewJournal(agent, projectId, outcome === 'proposed' && entry?.held ? 'held' : outcome, entry, by);
    this._changed();
    return { success: true };
  }

  /**
   * A line in the journal for the crew, from what the renderer says of the
   * proposal (`entry`: its kind, proposal, session tab, held reason).
   */
  _crewJournal(agent, projectId, event, entry, by = null) {
    A.journalAdd(this.store, {
      projectId, agentId: agent.id, template: agent.template, agentName: agent.name || null,
      kind: entry?.kind || agent.kinds.find((k) => A.CREW_KINDS.includes(k)) || null,
      event, proposal: entry?.proposal || null, subject: entry?.subject || null,
      tabId: entry?.tabId || null, held: entry?.held || null, by,
    });
  }

  /**
   * The crew saw something to do but waits (the Mechanic, for a session at
   * work to rest): only a journal line, so the user can tell it is on it.
   */
  crewWaiting({ projectId, agentId, entry = null }) {
    const agent = this._crewAgent(projectId, agentId, entry?.kind || null);
    if (!agent) return { success: false, error: 'No crew agent here' };
    this._crewJournal(agent, projectId, 'waiting', entry);
    this._changed();
    return { success: true };
  }

  /**
   * The Mechanic told the user instead of asking a session (its relay to
   * remote sessions off): a journal line, and the state is not raised again.
   * Not a proposal: neither the stats nor the hourly cap count it.
   */
  crewNotified({ projectId, agentId, key = null, entry = null }) {
    const agent = this._crewAgent(projectId, agentId, entry?.kind || null);
    if (!agent) return { success: false, error: 'No crew agent here' };
    if (key) A.markSeen(this.store, key);
    this._crewJournal(agent, projectId, 'notified', entry);
    this._changed();
    return { success: true };
  }

  /** Something the crew did alone, in AUTO: the day's log and the hourly cap count it. */
  crewHandled({ projectId, agentId, kind, proposal = null, key = null, seenKeys = [], entry = null }) {
    const agent = this._crewAgent(projectId, agentId, kind || null);
    if (!agent || !A.CREW_KINDS.includes(kind)) return { success: false, error: 'No crew agent here' };
    A.logHandled(this.store, { projectId, agentId, template: agent.template, agentName: agent.name || null, kind, proposal });
    for (const k of [key, ...(Array.isArray(seenKeys) ? seenKeys : [])]) if (k) A.markSeen(this.store, k);
    this._crewJournal(agent, projectId, 'handled', { ...(entry || {}), kind, proposal });
    this._changed();
    return { success: true };
  }

  /** "Not now" on the AUTO suggestion: it comes back after another run of answers taken as proposed. */
  declineAuto({ projectId, agentId }) {
    const stats = this.store.stats[A.statsKey(projectId, agentId)];
    if (!stats) return { success: false, error: 'No stats for this agent here' };
    stats.streak = 0;
    this._changed();
    return { success: true };
  }

  /**
   * A rule the agent follows from now on, usually written after a dismissed
   * proposal. `projectId` null keeps it for every project.
   */
  addLesson({ projectId = null, agentId, text, words = [], handoff = false }) {
    const clean = String(text || '').trim().slice(0, A.LESSON_MAX);
    if (!clean || !agentId) return { success: false, error: 'A rule needs some text' };
    const key = A.statsKey(projectId || A.EVERY_PROJECT, agentId);
    const lesson = A.normalizeLesson({ id: `l-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, text: clean, at: Date.now(), words, handoff });
    if (handoff && !lesson.handoff) return { success: false, error: 'A rule that leaves questions to you needs words saying which' };
    this.store.lessons[key] = [...(this.store.lessons[key] || []), lesson].slice(-A.LESSONS_MAX);
    this._changed();
    return { success: true, lesson };
  }

  removeLesson({ projectId = null, agentId, lessonId }) {
    const key = A.statsKey(projectId || A.EVERY_PROJECT, agentId);
    const list = this.store.lessons[key] || [];
    if (!list.some((l) => l.id === lessonId)) return { success: false, error: 'No such rule' };
    const rest = list.filter((l) => l.id !== lessonId);
    if (rest.length) this.store.lessons[key] = rest;
    else delete this.store.lessons[key];
    this._changed();
    return { success: true };
  }

  _agentTarget(projectId, agentId) {
    if (!projectId) {
      const agent = this.store.defaults.agents.find((a) => a.id === agentId);
      return agent ? { write: (patch) => Object.assign(agent, patch) } : null;
    }
    const project = this._project(projectId);
    const own = project.agents.find((a) => a.id === agentId);
    if (own) return { write: (patch) => Object.assign(own, patch) };
    if (!this.store.defaults.agents.some((a) => a.id === agentId)) return null;
    return { write: (patch) => { project.overrides[agentId] = { ...(project.overrides[agentId] || {}), ...patch }; } };
  }

  /**
   * Add an agent: a template (`{ template }`) or a custom one (`{ name,
   * instructions, kinds }`). It starts on, in ASK.
   */
  addAgent({ projectId = null, agent }) {
    // A role of the Autopilot exists once per pack, under its own id: there is
    // no second Mechanic or Ground crew to create, under any name.
    const template = agent?.template && A.TEMPLATES[agent.template] ? agent.template : null;
    if (agent?.template && !template) return { success: false, error: 'No such Autopilot role' };
    const id = template || `custom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const clean = A.normalizeAgent(template ? { id, template, enabled: true, mode: 'ask' } : { ...agent, id, template: null, enabled: true, mode: 'ask' });
    if (!clean) return { success: false, error: 'An agent needs one of your agents and something to answer' };
    const list = projectId ? this._project(projectId).agents : this.store.defaults.agents;
    const inPack = projectId ? A.packFor(this.store, projectId) : list;
    if (inPack.some((a) => a.id === clean.id || (clean.agentRef && a.agentRef === clean.agentRef))) return { success: false, error: 'Already in this pack' };
    list.push(clean);
    this._changed();
    return { success: true, agent: clean };
  }

  removeAgent({ projectId = null, agentId }) {
    const list = projectId ? this._project(projectId).agents : this.store.defaults.agents;
    const i = list.findIndex((a) => a.id === agentId);
    if (i < 0) return { success: false, error: 'Only an agent of this pack can be removed here' };
    list.splice(i, 1);
    this._changed();
    return { success: true };
  }

  destroy() {
    if (this._saveTimer) this.saveNow();
    this.chat?.setPermissionObserver(null);
  }
}

/** A proposal as the renderer gets it: no input beyond what it shows. */
function publicProposal(p) {
  return {
    requestId: p.requestId,
    sessionId: p.sessionId,
    projectId: p.projectId,
    agentId: p.agentId,
    template: p.template,
    agentName: p.agentName,
    kind: p.kind,
    // A report's proposal is drawn on its card, which the renderer finds by these.
    ...(p.reportId ? { tabId: p.tabId || null, reportId: p.reportId } : {}),
    status: p.status,
    proposal: p.proposal || null,
    held: p.held || null,
    appliedBy: p.appliedBy || null,
    error: p.error || null,
    reason: p.reason || null,
    rule: p.rule || null,
    at: p.at,
  };
}

module.exports = new AutopilotService();
module.exports.AutopilotService = AutopilotService;
