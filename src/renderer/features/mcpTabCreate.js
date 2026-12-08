/**
 * A tab opened over MCP (`terminal_create`, through the tabs/triggers
 * pipeline): in the background, in its project, and in a topic.
 *
 * The topic is what makes a session another one spawns findable: a session
 * asked to relaunch the work of a topic opens tabs that belong in it, and
 * before this they landed outside every group. By default the new tab joins
 * the caller's topic (terminal/topics.js topicForSpawn); the caller is known
 * for a chat session, whose call the app stamps on its way (PilotGuard). The
 * answer says which topic it joined, or why none, so the model can tell the
 * user rather than assume.
 */

'use strict';

const { topicForSpawn } = require('../ui/components/terminal/topics');

/**
 * @param {Object} data what the tool sent: projectId, mode, skipPermissions,
 *   name, prompt, topic, callerTabId
 * @param {Object} deps
 * @param {(id: string) => Object|null} deps.getProject
 * @param {{ createTerminal: Function }} deps.TerminalManager
 * @param {() => Map} deps.getTerminals the open tabs
 * @param {() => boolean} deps.skipPermissionsSetting the user's global setting
 * @returns {Promise<Object>} the tool's response
 */
async function createTabForMcp(data, { getProject, TerminalManager, getTerminals, skipPermissionsSetting }) {
  const project = getProject(data.projectId);
  if (!project) return { ok: false, error: `Project not found: ${data.projectId}` };
  const mode = data.mode === 'chat' ? 'chat' : 'terminal';
  // Honor bypass-permissions: prefer the explicit MCP flag, fall back to the
  // user's global setting (same default as creating a tab from the UI).
  // `_createChatTerminal` applies per-project overrides on top.
  const skipPermissions = typeof data.skipPermissions === 'boolean' ? data.skipPermissions : !!skipPermissionsSetting();
  const topic = topicForSpawn(data, getTerminals());
  const existingTabIds = new Set(Array.from(getTerminals().values()).map(t => t.tabId).filter(Boolean));

  // In the background: an agent's tab never takes the user off theirs, nor
  // off the project on screen, nor out of the field they type in.
  const id = await TerminalManager.createTerminal(project, {
    mode,
    runClaude: mode === 'chat',
    skipPermissions,
    background: true,
    ...(data.name ? { name: data.name, nameCustom: true } : {}),
    ...(data.prompt ? { initialPrompt: data.prompt } : {}),
    ...(topic ? { topic } : {}),
  });

  const terminals = getTerminals();
  let created = id != null ? terminals.get(id) : null;
  if (!created?.tabId) {
    created = Array.from(terminals.values()).find(td => td.tabId && !existingTabIds.has(td.tabId) && td.project?.id === project.id) || null;
  }
  if (!created?.tabId) return { ok: false, error: 'Tab was created but tabId could not be resolved' };

  // What it joined, read back from the tab: a plain shell cannot hold one.
  const joined = created.topic?.name || null;
  let topicNote = null;
  if (!joined && topic) topicNote = 'This kind of tab cannot be in a topic.';
  else if (!joined && !data.topic && !data.callerTabId) topicNote = 'Not in a topic: the calling session could not be told apart (only a chat session can pass its topic on).';
  return { ok: true, tabId: created.tabId, mode, projectId: project.id, skipPermissions, topic: joined, ...(topicNote ? { topicNote } : {}) };
}

module.exports = { createTabForMcp };
